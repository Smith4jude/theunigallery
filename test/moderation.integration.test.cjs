'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const Database = require('better-sqlite3');
const { io } = require(path.join(
  __dirname,
  '..',
  'react-client',
  'node_modules',
  'socket.io-client',
));
const { hashPassword } = require('../auth');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');
const { readJson: json, readText } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');
const adminToken = 'moderation-integration-admin-token';
const sessionExpiry = Date.now() + 60 * 60 * 1000;

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) =>
    error ? reject(error) : resolve()));
  return port;
}

function startServer(port, databasePath, url, output, uploadsDirectory) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      CORS_ALLOWED_ORIGINS: url,
      NODE_ENV: 'test',
      TRUSTED_PROXY_IPS: '127.0.0.1',
      ADMIN_TOKEN: adminToken,
      SUPPORT_EMAIL: 'support@example.test',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'moderation-integration-verification-key-32bytes',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk.toString()));
  child.stderr.on('data', (chunk) => output.push(chunk.toString()));
  return child;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Test server exited during startup.');
    try {
      const response = await fetch(`${url}/api/session`);
      if (response.status === 401) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Test server did not become ready.');
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => child.once('exit', resolve));
}

async function request(url, pathname, {
  method = 'GET',
  body,
  cookie,
  token,
  origin,
  forwardedFor,
} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (token) headers['X-Admin-Token'] = token;
  if (origin) headers.Origin = origin;
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function connectSocket(url, cookie) {
  const socket = io(url, {
    autoConnect: false,
    reconnection: false,
    extraHeaders: { Origin: url, Cookie: cookie },
    timeout: 5000,
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
    socket.connect();
  });
}

function waitForSocketDisconnect(socket) {
  if (!socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket was not disconnected.')), 5000);
    socket.once('disconnect', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

function nextSocketEvent(socket, event) {
  return new Promise((resolve) => socket.once(event, resolve));
}

function cookieFor(sessionId) {
  return `gpc_sid=${sessionId}`;
}

function createAccount(database, {
  username,
  role = 'client',
  passwordHash,
  isCreator = false,
  isAdmin = false,
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, verified_at, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot
    )
    VALUES (?, ?, 1, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', ?, ?, ?)
  `).run(
    username,
    `${username}@example.test`,
    new Date().toISOString(),
    Date.now(),
    Date.now(),
    Date.now(),
    passwordHash,
    isAdmin ? 'admin' : role,
    `${username} display`,
  ).lastInsertRowid);
  const personalIdentityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, 'personal')
  `).run(userId).lastInsertRowid);
  let creatorIdentityId = null;
  if (isCreator) {
    creatorIdentityId = Number(database.prepare(`
      INSERT INTO profile_identities (account_id, identity_type)
      VALUES (?, 'creator')
    `).run(userId).lastInsertRowid);
    database.prepare(`
      INSERT INTO creator_profiles (
        identity_id, user_id, business_name, business_name_key,
        profile_photo, category, bio, hourly_rate, accept_bookings, gear
      )
      VALUES (?, ?, ?, ?, '', 'Portrait', '', NULL, 1, '[]')
    `).run(creatorIdentityId, userId, `${username} studio`, `${username} studio`);
  }

  const activeIdentityId = isCreator ? creatorIdentityId : personalIdentityId;
  const sessionId = `${username}-session`;
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, activeIdentityId, sessionExpiry);
  return {
    id: userId,
    username,
    sessionId,
    cookie: cookieFor(sessionId),
    personalIdentityId,
    creatorIdentityId,
  };
}

function createPost(database, owner, filename, caption = 'Reported post caption') {
  database.prepare(`
    INSERT INTO posts (owner_id, identity_id, identity_type, photo_filename, caption)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    owner.id,
    owner.creatorIdentityId || owner.personalIdentityId,
    owner.creatorIdentityId ? 'creator' : 'personal',
    filename,
    caption,
  );
  return Number(database.prepare('SELECT last_insert_rowid() AS id').get().id);
}

async function report(
  url,
  user,
  targetType,
  targetId,
  reason = 'other',
  note = '',
  forwardedFor,
) {
  return request(url, '/api/reports', {
    method: 'POST',
    cookie: user.cookie,
    origin: url,
    forwardedFor,
    body: { targetType, targetId, reason, note },
  });
}

async function getReportId(database, targetType, targetId, reporterId) {
  return Number(database.prepare(`
    SELECT id FROM user_reports
    WHERE reporter_id = ? AND target_type = ? AND target_id = ?
  `).get(reporterId, targetType, String(targetId)).id);
}

test('moderation reports, evidence, and suspension are enforced end to end', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(
    __dirname,
    `moderation-integration-${process.pid}-${Date.now()}.db`,
  );
  const uploadsDirectory = createIsolatedTestDirectory('gpc-moderation-uploads-');
  const output = [];
  let child = startServer(port, databasePath, url, output, uploadsDirectory);
  const createdPostFiles = new Set();
  const sockets = [];
  let evidenceFiles = [];
  let database;

  try {
    try {
      await waitForServer(url, child);
    } catch (error) {
      if (child.exitCode === null &&
          output.join('').includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw new Error(`${error.message}\n${output.join('')}`);
    }

    database = new Database(databasePath);
    const passwordHash = await hashPassword('valid-password-123');
    const admin = createAccount(database, {
      username: 'moderator',
      isAdmin: true,
      passwordHash,
    });
    const secondAdmin = createAccount(database, {
      username: 'second-moderator',
      isAdmin: true,
      passwordHash,
    });
    const victim = createAccount(database, {
      username: 'creator-target',
      isCreator: true,
      passwordHash,
    });
    const reporters = Array.from({ length: 5 }, (_, index) => createAccount(database, {
      username: `reporter-${index + 1}`,
      passwordHash,
    }));

    fs.mkdirSync(path.join(uploadsDirectory, 'posts'), { recursive: true });
    function addPost(owner, caption) {
      const filename = `${crypto.randomUUID()}.jpg`;
      const originalPath = path.join(uploadsDirectory, 'posts', filename);
      const bytes = Buffer.from(`evidence:${filename}`);
      fs.writeFileSync(originalPath, bytes);
      createdPostFiles.add(filename);
      return { id: createPost(database, owner, filename, caption), filename, bytes };
    }

    const mainPost = addPost(victim, 'Coordinates: 5.5906, -0.1821');
    const ownPost = addPost(reporters[0], 'My own post');
    const adminPost = addPost(admin, 'Admin post');
    const ratePosts = Array.from({ length: 30 }, () => addPost(victim, 'Rate-limit target'));

    database.prepare(`
      UPDATE creator_profiles
      SET hourly_rate = 50000, accept_bookings = 1
      WHERE identity_id = ?
    `).run(victim.creatorIdentityId);
    const futureEventDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const bookingRequest = await request(url, '/book', {
      method: 'POST',
      cookie: reporters[0].cookie,
      origin: url,
      body: {
        creatorId: victim.creatorIdentityId,
        date: futureEventDate,
        time: '12:00',
        details: 'Campus portrait booking request',
      },
    });
    assert.equal(bookingRequest.status, 201, await readText(bookingRequest));
    const requestedBooking = (await json(bookingRequest)).booking;
    const bookingAccepted = await request(
      url,
      `/bookings/${requestedBooking.id}/respond`,
      {
        method: 'POST',
        cookie: victim.cookie,
        origin: url,
        body: { status: 'accepted' },
      },
    );
    assert.equal(bookingAccepted.status, 200, await readText(bookingAccepted));
    const earlyCompletion = await request(
      url,
      `/bookings/${requestedBooking.id}/complete`,
      { method: 'POST', cookie: victim.cookie, origin: url },
    );
    assert.equal(earlyCompletion.status, 409);

    database.prepare(`
      UPDATE bookings SET event_date = ?, event_time = '00:00' WHERE id = ?
    `).run(
      new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      requestedBooking.id,
    );
    const completedBookingResponse = await request(
      url,
      `/bookings/${requestedBooking.id}/complete`,
      { method: 'POST', cookie: victim.cookie, origin: url },
    );
    assert.equal(completedBookingResponse.status, 200);
    const completedBooking = (await json(completedBookingResponse)).booking;
    assert.equal(completedBooking.status, 'completed');
    assert.ok(completedBooking.completedAt);
    const clientBookingsResponse = await request(url, '/bookings', {
      cookie: reporters[0].cookie,
    });
    assert.equal(clientBookingsResponse.status, 200);
    assert.equal(
      (await json(clientBookingsResponse)).bookings
        .find((booking) => booking.id === requestedBooking.id).status,
      'completed',
    );

    const futureEventAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const eventCreateResponse = await request(url, '/api/events', {
      method: 'POST',
      cookie: reporters[2].cookie,
      origin: url,
      body: {
        title: 'Campus photo walk',
        details: 'Meet by the library.',
        venue: 'Main library',
        startsAt: futureEventAt,
      },
    });
    assert.equal(eventCreateResponse.status, 201);
    const eventId = (await json(eventCreateResponse)).eventId;
    const rsvpResponse = await request(url, `/api/events/${eventId}/rsvp`, {
      method: 'POST',
      cookie: reporters[3].cookie,
      origin: url,
      body: { going: true },
    });
    assert.equal(rsvpResponse.status, 200);
    assert.equal((await json(rsvpResponse)).goingCount, 1);

    const pollCreateResponse = await request(url, '/api/polls', {
      method: 'POST',
      cookie: reporters[2].cookie,
      origin: url,
      body: {
        question: 'Where should we meet?',
        options: ['Library', 'Garden'],
        closesAt: futureEventAt,
      },
    });
    assert.equal(pollCreateResponse.status, 201);
    const pollId = (await json(pollCreateResponse)).pollId;
    let feed = (await json(await request(url, '/api/feed', {
      cookie: reporters[3].cookie,
    }))).items;
    const creatorFeedResponse = await request(url, '/api/feed?role=creator', {
      cookie: reporters[3].cookie,
    });
    assert.equal(creatorFeedResponse.status, 200);
    const creatorFeed = (await json(creatorFeedResponse)).items;
    assert.ok(creatorFeed.some((item) => item.type === 'photo' && item.id === mainPost.id));
    assert.ok(!creatorFeed.some((item) => item.identity?.type === 'personal'));
    assert.ok(!creatorFeed.some((item) => item.type === 'photo' && item.id === ownPost.id));
    assert.ok(!creatorFeed.some((item) => item.type === 'event' || item.type === 'poll'));
    const studentFeedResponse = await request(url, '/api/feed?role=student', {
      cookie: reporters[3].cookie,
    });
    assert.equal(studentFeedResponse.status, 200);
    const studentFeed = (await json(studentFeedResponse)).items;
    assert.ok(studentFeed.some((item) => item.type === 'photo' && item.id === ownPost.id));
    assert.ok(studentFeed.every((item) => item.identity?.type === 'personal'));
    assert.ok(!studentFeed.some((item) => item.type === 'photo' && item.id === mainPost.id));
    const invalidRoleResponse = await request(url, '/api/feed?role=everyone', {
      cookie: reporters[3].cookie,
    });
    assert.equal(invalidRoleResponse.status, 400);
    let poll = feed.find((item) => item.type === 'poll' && item.id === pollId);
    assert.ok(poll);
    await request(url, `/api/polls/${pollId}/votes`, {
      method: 'POST',
      cookie: reporters[3].cookie,
      origin: url,
      body: { optionId: poll.options[0].id },
    });
    const changedVoteResponse = await request(url, `/api/polls/${pollId}/votes`, {
      method: 'POST',
      cookie: reporters[3].cookie,
      origin: url,
      body: { optionId: poll.options[1].id },
    });
    assert.equal(changedVoteResponse.status, 200);
    feed = (await json(await request(url, '/api/feed', {
      cookie: reporters[3].cookie,
    }))).items;
    poll = feed.find((item) => item.type === 'poll' && item.id === pollId);
    assert.equal(poll.viewerVoteOptionId, poll.options[1].id);
    assert.deepEqual(poll.options.map((option) => option.voteCount), [0, 1]);
    assert.equal(Object.hasOwn(poll, 'voters'), false);

    const nonAdminQueue = await request(url, '/admin/reports', {
      cookie: reporters[0].cookie,
      token: adminToken,
    });
    assert.equal(nonAdminQueue.status, 403);
    const nonAdminAudit = await request(url, '/admin/audit', {
      cookie: reporters[0].cookie,
      token: adminToken,
    });
    assert.equal(nonAdminAudit.status, 403);

    const selfReport = await report(url, reporters[0], 'post', ownPost.id);
    assert.equal(selfReport.status, 400);
    const adminReport = await report(url, reporters[0], 'post', adminPost.id);
    assert.equal(adminReport.status, 400);

    const firstReport = await report(
      url,
      reporters[0],
      'post',
      mainPost.id,
      'inappropriate content',
      'Coordinates 5.5906, -0.1821',
    );
    assert.equal(firstReport.status, 200);
    const firstBody = await json(firstReport);
    assert.deepEqual(firstBody, { ok: true, message: "Thanks, we'll review this" });
    assert.doesNotMatch(JSON.stringify(firstBody), /reporter-1|@example\.test/);
    const duplicateReport = await report(
      url,
      reporters[0],
      'post',
      mainPost.id,
      'inappropriate content',
    );
    assert.equal(duplicateReport.status, firstReport.status);
    assert.deepEqual(await json(duplicateReport), firstBody);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM user_reports
      WHERE reporter_id = ? AND target_type = 'post' AND target_id = ?
    `).get(reporters[0].id, String(mainPost.id)).count, 1);

    const profileReport = await report(
      url,
      reporters[0],
      'profile',
      victim.creatorIdentityId,
      'impersonation',
    );
    assert.equal(profileReport.status, 200);
    const profileReportId = await getReportId(
      database,
      'profile',
      victim.creatorIdentityId,
      reporters[0].id,
    );

    // Personal (student) profile reports carry the display name and reason
    // only: the snapshot must never contain location, a distance band,
    // email, or phone.
    const personalTarget = createAccount(database, {
      username: 'personal-target',
      passwordHash,
    });
    const personalReporter = createAccount(database, {
      username: 'personal-reporter',
      passwordHash,
    });
    database.prepare(`
      UPDATE users SET spot = '5.5906, -0.1821 Ada Lovelace', phone = '+2335550100'
      WHERE id = ?
    `).run(personalTarget.id);
    const personalReport = await report(
      url,
      personalReporter,
      'profile',
      personalTarget.personalIdentityId,
      'harassment',
    );
    assert.equal(personalReport.status, 200, await readText(personalReport));
    const personalReportRow = database.prepare(`
      SELECT target_display_name, reason, snapshot_json FROM user_reports
      WHERE reporter_id = ? AND target_type = 'profile' AND target_id = ?
    `).get(personalReporter.id, String(personalTarget.personalIdentityId));
    const personalSnapshot = JSON.parse(personalReportRow.snapshot_json);
    assert.deepEqual(Object.keys(personalSnapshot).sort(), ['displayName', 'type']);
    assert.equal(personalSnapshot.type, 'personal profile');
    assert.match(personalSnapshot.displayName, /\[location removed\] Ada Lovelace/);
    assert.equal(personalReportRow.reason, 'harassment');
    assert.equal(personalReportRow.target_display_name, personalSnapshot.displayName);
    assert.doesNotMatch(personalReportRow.snapshot_json, /5\.5906|-0\.1821/);
    assert.doesNotMatch(personalReportRow.snapshot_json, /example\.test|\+2335550100/);
    assert.doesNotMatch(personalReportRow.snapshot_json, /ringBand|within \d+ m/i);

    assert.equal((await report(
      url,
      personalTarget,
      'profile',
      personalTarget.personalIdentityId,
    )).status, 400);
    assert.equal((await report(
      url,
      personalReporter,
      'profile',
      999999,
    )).status, 404);

    const messageResponse = await request(url, '/send-message', {
      method: 'POST',
      cookie: victim.cookie,
      body: {
        toIdentityId: reporters[0].personalIdentityId,
        text: 'Unsafe coordinates: 5.5906, -0.1821',
      },
    });
    assert.equal(messageResponse.status, 201, await readText(messageResponse));
    const message = (await json(messageResponse)).message;
    const messageReport = await report(
      url,
      reporters[0],
      'message',
      message.id,
      'harassment',
    );
    assert.equal(messageReport.status, 200);
    const selfMessageReport = await report(
      url,
      victim,
      'message',
      message.id,
      'other',
    );
    assert.equal(selfMessageReport.status, 400);

    const extraRatePost = ratePosts[0];
    assert.equal((await report(url, reporters[0], 'post', extraRatePost.id)).status, 200);
    assert.equal((await report(url, reporters[0], 'post', ratePosts[1].id)).status, 429);
    const duplicateAfterLimit = await report(url, reporters[0], 'post', mainPost.id);
    assert.equal(duplicateAfterLimit.status, 200);
    assert.deepEqual(await json(duplicateAfterLimit), firstBody);

    const mainReportId = await getReportId(
      database,
      'post',
      mainPost.id,
      reporters[0].id,
    );
    fs.unlinkSync(path.join(uploadsDirectory, 'posts', mainPost.filename));
    database.prepare('DELETE FROM posts WHERE id = ?').run(mainPost.id);
    const mainDetailResponse = await request(url, `/admin/reports/${mainReportId}`, {
      cookie: admin.cookie,
      token: adminToken,
    });
    assert.equal(mainDetailResponse.status, 200);
    const mainDetail = (await json(mainDetailResponse)).report;
    assert.equal(mainDetail.reporterId, reporters[0].id);
    assert.equal(mainDetail.targetUserId, victim.id);
    assert.match(mainDetail.snapshot.caption, /\[location removed\]/);
    assert.doesNotMatch(JSON.stringify(mainDetail), /5\.5906|0\.1821|@example\.test/);
    assert.ok(mainDetail.evidenceUrl);
    const evidenceResponse = await request(url, mainDetail.evidenceUrl, {
      cookie: admin.cookie,
      token: adminToken,
    });
    assert.equal(evidenceResponse.status, 200);
    assert.equal(Buffer.from(await evidenceResponse.arrayBuffer()).toString(), mainPost.bytes.toString());

    const unauthorizedDetail = await request(url, `/admin/reports/${mainReportId}`, {
      cookie: reporters[0].cookie,
      token: adminToken,
    });
    assert.equal(unauthorizedDetail.status, 403);

    const removalPost = ratePosts[2];
    assert.equal((await report(url, reporters[1], 'post', removalPost.id)).status, 200);
    const removalReportId = await getReportId(
      database,
      'post',
      removalPost.id,
      reporters[1].id,
    );
    const crossSiteAction = await request(
      url,
      `/admin/reports/${removalReportId}/action`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: 'https://attacker.invalid',
        body: { action: 'remove_content', reason: 'Policy violation', confirmed: true },
      },
    );
    assert.equal(crossSiteAction.status, 403);
    const removeResponse = await request(
      url,
      `/admin/reports/${removalReportId}/action`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: url,
        body: {
          action: 'remove_content',
          reason: 'Policy violation',
          confirmed: true,
        },
      },
    );
    assert.equal(removeResponse.status, 200, await readText(removeResponse));
    assert.ok(database.prepare('SELECT removed_at FROM posts WHERE id = ?')
      .get(removalPost.id).removed_at);
    assert.equal(fs.existsSync(path.join(uploadsDirectory, 'posts', removalPost.filename)), true);
    const removedPostResponse = await request(url, `/api/posts/${removalPost.id}/photo`, {
      cookie: reporters[0].cookie,
    });
    assert.equal(removedPostResponse.status, 404);

    const interactionPost = ratePosts[0];
    const likedPostResponse = await request(
      url,
      `/api/posts/${interactionPost.id}/likes`,
      { method: 'POST', cookie: reporters[0].cookie, origin: url },
    );
    assert.equal(likedPostResponse.status, 200);
    assert.deepEqual(await json(likedPostResponse), {
      ok: true,
      liked: true,
      likeCount: 1,
    });
    const feedResponse = await request(url, '/api/feed', {
      cookie: reporters[0].cookie,
    });
    assert.equal(feedResponse.status, 200);
    const feedItem = (await json(feedResponse)).items.find(
      (item) => item.type === 'photo' && item.id === interactionPost.id,
    );
    assert.equal(feedItem.viewerLiked, true);
    assert.equal(feedItem.likeCount, 1);
    const unlikedPostResponse = await request(
      url,
      `/api/posts/${interactionPost.id}/likes`,
      { method: 'DELETE', cookie: reporters[0].cookie, origin: url },
    );
    assert.equal(unlikedPostResponse.status, 200);
    assert.equal((await json(unlikedPostResponse)).likeCount, 0);

    const ownCommentResponse = await request(
      url,
      `/api/posts/${interactionPost.id}/comments`,
      {
        method: 'POST',
        cookie: reporters[0].cookie,
        origin: url,
        body: { body: 'A reportable comment' },
      },
    );
    assert.equal(ownCommentResponse.status, 201);
    const ownComment = (await json(ownCommentResponse)).comment;
    const ownCommentDeleteResponse = await request(
      url,
      `/api/posts/${interactionPost.id}/comments/${ownComment.id}`,
      { method: 'DELETE', cookie: reporters[0].cookie, origin: url },
    );
    assert.equal(ownCommentDeleteResponse.status, 200);
    const createdCommentResponse = await request(
      url,
      `/api/posts/${interactionPost.id}/comments`,
      {
        method: 'POST',
        cookie: reporters[0].cookie,
        origin: url,
        body: { body: 'A reportable comment' },
      },
    );
    assert.equal(createdCommentResponse.status, 201);
    const createdComment = (await json(createdCommentResponse)).comment;
    const commentReportResponse = await report(
      url,
      reporters[1],
      'comment',
      createdComment.id,
      'inappropriate content',
    );
    assert.equal(commentReportResponse.status, 200, await readText(commentReportResponse));
    const commentReportId = await getReportId(
      database,
      'comment',
      createdComment.id,
      reporters[1].id,
    );
    const removeCommentResponse = await request(
      url,
      `/admin/reports/${commentReportId}/action`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: url,
        body: {
          action: 'remove_content',
          reason: 'Policy violation',
          confirmed: true,
        },
      },
    );
    assert.equal(removeCommentResponse.status, 200, await readText(removeCommentResponse));
    assert.equal(database.prepare('SELECT id FROM post_comments WHERE id = ?')
      .get(createdComment.id), undefined);
    const commentsAfterRemoval = await request(
      url,
      `/api/posts/${interactionPost.id}/comments`,
      { cookie: reporters[0].cookie },
    );
    assert.equal(commentsAfterRemoval.status, 200);
    assert.deepEqual((await json(commentsAfterRemoval)).comments, []);

    const rateTargetIds = ratePosts.slice(3).map((post) => post.id);
    const ipReporters = Array.from({ length: 5 }, (_, index) => createAccount(database, {
      username: `ip-reporter-${index + 1}`,
      passwordHash,
    }));
    const rateLimitTestIp = '198.51.100.27';
    for (const reporter of ipReporters.slice(0, 4)) {
      for (let index = 0; index < 5; index += 1) {
        const targetId = rateTargetIds.shift();
        const response = await report(
          url,
          reporter,
          'post',
          targetId,
          'other',
          '',
          rateLimitTestIp,
        );
        assert.equal(response.status, 200, await readText(response));
      }
    }
    const ipLimited = await report(
      url,
      ipReporters[4],
      'post',
      rateTargetIds.shift(),
      'other',
      '',
      rateLimitTestIp,
    );
    assert.equal(ipLimited.status, 429);

    database.prepare(`
      INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details, status)
      VALUES (?, ?, '2030-01-01', '12:00', 'A future event booking', 'accepted')
    `).run(reporters[0].id, victim.id);

    const availabilityResponse = await request(url, '/api/availability', {
      method: 'POST',
      cookie: victim.cookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(availabilityResponse.status, 200, await readText(availabilityResponse));

    const creatorSocket = await connectSocket(url, victim.cookie);
    sockets.push(creatorSocket);
    assert.deepEqual(await emitWithAck(creatorSocket, 'location:update', {
      latitude: 5.5906,
      longitude: -0.1821,
      accuracy: 5,
    }), { ok: true });
    const reporterSocket = await connectSocket(url, reporters[0].cookie);
    sockets.push(reporterSocket);
    assert.deepEqual(await emitWithAck(reporterSocket, 'location:update', {
      latitude: 5.5907,
      longitude: -0.1822,
      accuracy: 5,
    }), { ok: true });
    const initialRadar = nextSocketEvent(reporterSocket, 'radar:results');
    reporterSocket.emit('radar:query', { radius: 50 });
    const radarBeforeSuspension = await initialRadar;
    assert.ok(radarBeforeSuspension.creators.some(
      (creator) => creator.id === victim.creatorIdentityId,
    ));
    assert.doesNotMatch(JSON.stringify(radarBeforeSuspension), /5\.5906|-0\.1821/);

    const radarAfterSuspension = nextSocketEvent(reporterSocket, 'radar:update');
    const creatorDisconnected = waitForSocketDisconnect(creatorSocket);
    const suspendResponse = await request(
      url,
      `/admin/reports/${profileReportId}/action`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: url,
        body: {
          action: 'suspend',
          reason: 'Repeated community-guideline violations',
          confirmed: true,
        },
      },
    );
    assert.equal(suspendResponse.status, 200, await readText(suspendResponse));
    await creatorDisconnected;
    const updatedRadar = await radarAfterSuspension;
    assert.equal(updatedRadar.creators.some(
      (creator) => creator.id === victim.creatorIdentityId,
    ), false);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?
    `).get(victim.id).count, 0);

    const suspendedSession = await request(url, '/api/session', { cookie: victim.cookie });
    assert.equal(suspendedSession.status, 401);
    const suspendedLogin = await request(url, '/login', {
      method: 'POST',
      body: { username: victim.username, password: 'valid-password-123' },
    });
    assert.equal(suspendedLogin.status, 403);
    assert.equal(
      (await json(suspendedLogin)).error,
      'Account unavailable. Contact support@example.test.',
    );

    const unavailableBooking = await request(url, '/bookings', {
      cookie: reporters[0].cookie,
    });
    assert.equal(unavailableBooking.status, 200);
    const bookingDuringSuspension = (await json(unavailableBooking)).bookings[0];
    assert.equal(bookingDuringSuspension.status, 'accepted');
    assert.equal(bookingDuringSuspension.unavailable, true);

    const unavailableMessage = await request(url, '/send-message', {
      method: 'POST',
      cookie: reporters[0].cookie,
      body: { toIdentityId: victim.creatorIdentityId, text: 'New message' },
    });
    assert.equal(unavailableMessage.status, 409);
    const unavailableBookingRequest = await request(url, '/book', {
      method: 'POST',
      cookie: reporters[0].cookie,
      body: {
        creatorId: victim.creatorIdentityId,
        date: '2030-02-01',
        time: '10:00',
        details: 'New booking request',
      },
    });
    assert.equal(unavailableBookingRequest.status, 409);

    const publicPostsDuringSuspension = await request(url, '/api/posts', {
      cookie: reporters[0].cookie,
    });
    assert.equal((await json(publicPostsDuringSuspension)).posts.some(
      (post) => post.identity?.id === victim.creatorIdentityId,
    ), false);

    for (const socket of sockets) {
      socket.disconnect();
    }
    sockets.length = 0;
    await stopServer(child);
    child = startServer(port, databasePath, url, output, uploadsDirectory);
    await waitForServer(url, child);
    const loginAfterRestart = await request(url, '/login', {
      method: 'POST',
      body: { username: victim.username, password: 'valid-password-123' },
    });
    assert.equal(loginAfterRestart.status, 403);

    const adminCannotSuspendSelf = await request(
      url,
      `/admin/users/${admin.id}/suspend`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: url,
        body: { reason: 'Test action', confirmed: true },
      },
    );
    assert.equal(adminCannotSuspendSelf.status, 403);
    const adminCannotSuspendAnotherAdmin = await request(
      url,
      `/admin/users/${secondAdmin.id}/suspend`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: url,
        body: { reason: 'Test action', confirmed: true },
      },
    );
    assert.equal(adminCannotSuspendAnotherAdmin.status, 403);

    const unsuspendResponse = await request(
      url,
      `/admin/users/${victim.id}/unsuspend`,
      {
        method: 'POST',
        cookie: admin.cookie,
        token: adminToken,
        origin: url,
        body: { reason: 'Review complete', confirmed: true },
      },
    );
    assert.equal(unsuspendResponse.status, 200, await readText(unsuspendResponse));

    const victimLoginAfterUnsuspend = await request(url, '/login', {
      method: 'POST',
      body: { username: victim.username, password: 'valid-password-123' },
    });
    assert.equal(victimLoginAfterUnsuspend.status, 200);
    const loginCookie = victimLoginAfterUnsuspend.headers.get('set-cookie')
      .split(';', 1)[0];
    const switchToCreator = await request(url, '/api/identity', {
      method: 'POST',
      cookie: loginCookie,
      body: { identityType: 'creator' },
    });
    assert.equal(switchToCreator.status, 200);
    const restoredProfile = await request(url, '/api/me', { cookie: loginCookie });
    const restoredUser = (await json(restoredProfile)).user;
    assert.equal(restoredUser.creatorProfile.available, false);

    const bookingAfterUnsuspension = await request(url, '/bookings', {
      cookie: reporters[0].cookie,
    });
    const restoredBooking = (await json(bookingAfterUnsuspension)).bookings[0];
    assert.equal(restoredBooking.status, 'accepted');
    assert.equal(restoredBooking.unavailable, false);

    const auditResponse = await request(url, '/admin/audit', {
      cookie: admin.cookie,
      token: adminToken,
    });
    assert.equal(auditResponse.status, 200);
    const auditBody = await json(auditResponse);
    assert.ok(auditBody.entries.some((entry) => entry.action === 'report.remove_content'));
    assert.ok(auditBody.entries.some((entry) => entry.action === 'report.suspend'));
    assert.ok(auditBody.entries.some((entry) => entry.action === 'user.unsuspend'));
    assert.doesNotMatch(JSON.stringify(auditBody), /Unsafe coordinates|5\.5906|-0\.1821|@example\.test/);

    const adminPage = await request(url, '/admin', { cookie: admin.cookie });
    assert.equal(adminPage.status, 200);
    const adminHtml = await readText(adminPage);
    assert.doesNotMatch(adminHtml, /Live Chat|Live Network Map|leaflet|formatCoordinate|latitude|longitude/i);

    const suspendedSockets = await Promise.allSettled([
      connectSocket(url, victim.cookie),
    ]);
    assert.equal(suspendedSockets[0].status, 'rejected');

    const userReportsTable = database.prepare(`
      SELECT COUNT(*) AS count FROM user_reports WHERE snapshot_json IS NOT NULL
    `).get().count;
    assert.ok(userReportsTable > 0);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await stopServer(child);
    if (database) {
      evidenceFiles = database.prepare(`
        SELECT evidence_path FROM user_reports WHERE evidence_path IS NOT NULL
      `).all().map((row) => row.evidence_path);
      database.close();
    } else if (fs.existsSync(databasePath)) {
      const cleanupDatabase = new Database(databasePath);
      evidenceFiles = cleanupDatabase.prepare(`
        SELECT evidence_path FROM user_reports WHERE evidence_path IS NOT NULL
      `).all().map((row) => row.evidence_path);
      cleanupDatabase.close();
    }
    for (const filename of createdPostFiles) {
      fs.rmSync(path.join(uploadsDirectory, 'posts', filename), { force: true });
    }
    for (const filename of evidenceFiles) {
      fs.rmSync(path.join(uploadsDirectory, 'moderation-evidence', filename), { force: true });
    }
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(uploadsDirectory);
  }
});
