'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const { MAX_RADAR_SEARCHES_PER_HOUR } = require('../live-location');
const { io } = require(path.join(__dirname, '..', 'react-client', 'node_modules', 'socket.io-client'));
const { realImageDataUrl } = require('./helpers/real-image-fixture.cjs');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');
const { readJson, readText } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');

async function findAvailablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) =>
    error ? reject(error) : resolve()));
  return port;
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

async function request(url, pathname, {
  method = 'GET',
  body,
  cookie,
  adminToken,
  forwardedFor,
  origin,
} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  if (origin) headers.Origin = origin;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function createUser(url, {
  username,
  role,
  databasePath,
  getOutput,
  profilePhoto,
  emailVerified = true,
  verificationIp,
}) {
  const outputStart = getOutput?.().length || 0;
  const response = await request(url, '/register', {
    method: 'POST',
    body: {
      username,
      displayName: `Test ${username}`,
      email: `${username}@example.test`,
      password: 'valid-password-123',
      ageConsent: true,
      privacyAccepted: true,
    },
    forwardedFor: verificationIp,
  });
  assert.equal(response.status, 202);
  const registrationData = await readJson(response);
  assert.equal(registrationData.redirect, '/verify-email');
  assert.equal(registrationData.verificationEmailSent, undefined);
  assert.equal(registrationData.verificationEmailMessage,
    'If this address can be used, check your inbox for next steps.');
  const registrationCookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  assert.match(registrationCookie || '', /^gpc_registration=/);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(response.headers.get('set-cookie'), /SameSite=Lax/i);
  assert.doesNotMatch(response.headers.get('set-cookie'), /Secure/i);
  assert.doesNotMatch(response.headers.get('set-cookie'), /gpc_sid=/);

  let code;
  for (let attempt = 0; attempt < 50 && !code; attempt += 1) {
    const newOutput = getOutput?.().slice(outputStart) || '';
    code = newOutput.match(/\[TEST\] Email verification code: (\d{6})/)?.[1];
    if (!code) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(code, 'test email provider did not expose the verification code');
  const verifyResponse = await request(url, '/api/email-verification/verify', {
    method: 'POST',
    cookie: registrationCookie,
    body: { code },
  });
  assert.equal(verifyResponse.status, 200, await readText(verifyResponse));
  const sessionCookie = (verifyResponse.headers.getSetCookie?.() ||
    [verifyResponse.headers.get('set-cookie') || ''])
    .find((value) => value.startsWith('gpc_sid='));
  assert.ok(sessionCookie);
  const cookie = sessionCookie.split(';', 1)[0];

  const roleResponse = await request(url, '/api/role', {
    method: 'POST',
    cookie,
    body: { role },
  });
  assert.equal(roleResponse.status, 200);
  if (role === 'creator') {
    const creatorResponse = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie,
      body: {
        businessName: `${username} Studio`,
        category: 'Portrait',
        profilePhoto,
        hourlyRateMinor: 10000,
        acceptBookings: true,
      },
    });
    assert.equal(creatorResponse.status, 200, await readText(creatorResponse));
  }
  if (!emailVerified) {
    const unverifyDatabase = new Database(databasePath);
    try {
      assert.equal(unverifyDatabase.prepare(
        'UPDATE users SET email_verified = 0, verified_at = NULL WHERE username = ?',
      ).run(username).changes, 1);
    } finally {
      unverifyDatabase.close();
    }
  }
  return cookie;
}

function connectSocket(url, cookie, origin = url) {
  const socket = io(url, {
    autoConnect: false,
    reconnection: false,
    extraHeaders: {
      ...(origin ? { Origin: origin } : {}),
      ...(origin === null ? { 'Sec-Fetch-Site': 'same-origin' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    timeout: 5000,
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (error) => reject(error));
    socket.connect();
  });
}

function waitForSocketDisconnect(socket) {
  if (!socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('disconnect', handleDisconnect);
      reject(new Error('Socket was not disconnected after the identity switch.'));
    }, 5000);
    function handleDisconnect() {
      clearTimeout(timer);
      resolve();
    }
    socket.once('disconnect', handleDisconnect);
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

function nextRadarResults(socket, eventName = 'radar:results') {
  return new Promise((resolve) => socket.once(eventName, resolve));
}

function waitForCreatorGone(socket, creatorId, timeoutMs = 18000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('radar:update', handleUpdate);
      reject(new Error('Creator expiry was not broadcast to the live radar.'));
    }, timeoutMs);
    function handleUpdate(data) {
      if (!Array.isArray(data?.creators) ||
          data.creators.some((creator) => creator.id === creatorId)) return;
      clearTimeout(timer);
      socket.off('radar:update', handleUpdate);
      resolve(data);
    }
    socket.on('radar:update', handleUpdate);
  });
}

function waitForSocketEvent(socket, eventName, timeoutMs = 18000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handleEvent);
      reject(new Error(`Socket did not emit ${eventName}.`));
    }, timeoutMs);
    function handleEvent(data) {
      clearTimeout(timer);
      resolve(data);
    }
    socket.once(eventName, handleEvent);
  });
}

test('authenticated live radar filters availability and never returns coordinates', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-live-location-db-');
  const databasePath = path.join(
    databaseDirectory,
    `admin-integration-${process.pid}-${Date.now()}.db`,
  );
  const uploadsDirectory = createIsolatedTestDirectory('gpc-live-location-uploads-');
  const adminToken = 'integration-test-admin-token';
  const profilePhoto = await realImageDataUrl('jpeg');

  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
      TRUSTED_PROXY_IPS: '127.0.0.1',
      ADMIN_TOKEN: adminToken,
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'integration-email-verification-secret-32-bytes',
      GPC_TEST_LOG_EMAIL_CODES: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sockets = [];
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  try {
    try {
      await waitForServer(url, child);
    } catch (error) {
      if (child.exitCode === null && output.includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw new Error(`${error.message}\n${output}`);
    }

  const activeCreatorCookie = await createUser(url, {
      username: 'activecreator',
      role: 'creator',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      verificationIp: '192.0.2.1',
    });
    const unavailableCreatorCookie = await createUser(url, {
      username: 'unavailablecreator',
      role: 'creator',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      verificationIp: '192.0.2.2',
    });
    const studentCookie = await createUser(url, {
      username: 'radarstudent',
      role: 'student',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      verificationIp: '192.0.2.3',
    });
    const sharingStateDatabase = new Database(databasePath);
    let activeSharingExpiry;
    try {
      const personalIdentityId = sharingStateDatabase.prepare(`
        SELECT id FROM profile_identities
        WHERE account_id = (SELECT id FROM users WHERE username = 'radarstudent')
          AND identity_type = 'personal'
      `).get().id;
      activeSharingExpiry = Date.now() + 60_000;
      sharingStateDatabase.prepare(`
        UPDATE profile_identities
        SET sharing_mode = 'friends', sharing_expires_at = ?
        WHERE id = ?
      `).run(activeSharingExpiry, personalIdentityId);
    } finally {
      sharingStateDatabase.close();
    }
    const activeSharingMe = (await readJson(await request(url, '/api/me', {
      cookie: studentCookie,
    }))).user;
    assert.equal(activeSharingMe.personalSharingMode, 'friends');
    assert.equal(activeSharingMe.personalSharingExpiresAt, activeSharingExpiry);
    const activeSharingSession = (await readJson(await request(url, '/api/session', {
      cookie: studentCookie,
    }))).user;
    assert.equal(activeSharingSession.personalSharingMode, 'friends');
    assert.equal(activeSharingSession.personalSharingExpiresAt, activeSharingExpiry);

    const expiredSharingDatabase = new Database(databasePath);
    try {
      expiredSharingDatabase.prepare(`
        UPDATE profile_identities
        SET sharing_expires_at = ?
        WHERE account_id = (SELECT id FROM users WHERE username = 'radarstudent')
          AND identity_type = 'personal'
      `).run(Date.now() + 100);
    } finally {
      expiredSharingDatabase.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    const expiredSharingMe = (await readJson(await request(url, '/api/me', {
      cookie: studentCookie,
    }))).user;
    assert.equal(expiredSharingMe.personalSharingMode, 'ghost');
    assert.equal(expiredSharingMe.personalSharingExpiresAt, null);
    const friendViewerCookie = await createUser(url, {
      username: 'radarfriendviewer',
      role: 'student',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      verificationIp: '192.0.2.6',
    });
    const strangerCookie = await createUser(url, {
      username: 'radarstranger',
      role: 'student',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      verificationIp: '192.0.2.7',
    });
    const friendDatabase = new Database(databasePath);
    try {
      const friendIds = friendDatabase.prepare(`
        SELECT id FROM users WHERE username IN ('radarstudent', 'radarfriendviewer')
      `).all().map((row) => row.id);
      assert.equal(friendIds.length, 2);
      const [userLowId, userHighId] = friendIds.sort((first, second) => first - second);
      friendDatabase.prepare(`
        INSERT INTO friendships (
          user_low_id, user_high_id, requester_id, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'accepted', ?, ?)
      `).run(userLowId, userHighId, userLowId, Date.now(), Date.now());
    } finally {
      friendDatabase.close();
    }
    const adminCookie = await createUser(url, {
      username: 'radartestadmin',
      role: 'student',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      verificationIp: '192.0.2.4',
    });
    const unverifiedStudentCookie = await createUser(url, {
      username: 'unverifiedstudent',
      role: 'student',
      databasePath,
      getOutput: () => output,
      profilePhoto,
      emailVerified: false,
      verificationIp: '192.0.2.5',
    });
    const defaultMapVisibility = await request(url, '/api/me', {
      cookie: studentCookie,
    });
    assert.equal((await readJson(defaultMapVisibility)).user.personalMapVisible, false);
    const enableMapVisibility = await request(url, '/api/map-visibility', {
      method: 'POST',
      cookie: studentCookie,
      body: { visible: true },
      origin: url,
    });
    assert.equal(enableMapVisibility.status, 403);
    assert.match((await readJson(enableMapVisibility)).error, /visibility is disabled/i);
    const hiddenAfterRejectedEnable = await request(url, '/api/me', {
      cookie: studentCookie,
    });
    assert.equal((await readJson(hiddenAfterRejectedEnable)).user.personalMapVisible, false);
    const visibilityDatabase = new Database(databasePath);
    try {
      const personalIdentityId = visibilityDatabase.prepare(`
        SELECT id FROM profile_identities
        WHERE account_id = (SELECT id FROM users WHERE username = 'radarstudent')
          AND identity_type = 'personal'
      `).get().id;
      assert.throws(() => visibilityDatabase.prepare(`
        UPDATE profile_identities SET show_on_map = 1 WHERE id = ?
      `).run(personalIdentityId), /Student map visibility is disabled/);
      assert.equal(visibilityDatabase.prepare(`
        SELECT show_on_map FROM profile_identities WHERE id = ?
      `).get(personalIdentityId).show_on_map, 0);
    } finally {
      visibilityDatabase.close();
    }
    const disableMapVisibility = await request(url, '/api/map-visibility', {
      method: 'POST',
      cookie: studentCookie,
      body: { visible: false },
      origin: url,
    });
    assert.deepEqual(await readJson(disableMapVisibility), { ok: true, visible: false });
    const unverifiedMapVisibility = await request(url, '/api/map-visibility', {
      method: 'POST',
      cookie: unverifiedStudentCookie,
      body: { visible: true },
      origin: url,
    });
    assert.equal(unverifiedMapVisibility.status, 403);
    const changeEmailResponse = await request(url, '/api/account/email', {
      method: 'POST',
      cookie: unverifiedStudentCookie,
      body: { email: 'new-unverifiedstudent@example.test' },
    });
    const changeEmailData = await readJson(changeEmailResponse);
    assert.equal(changeEmailResponse.status, 200);
    assert.equal(changeEmailData.emailChanged, true);
    assert.equal(changeEmailData.verificationEmailSent, true);
    const immediateResendResponse = await request(
      url,
      '/api/email-verification/resend',
      { method: 'POST', cookie: unverifiedStudentCookie },
    );
    const immediateResendData = await readJson(immediateResendResponse);
    assert.equal(immediateResendResponse.status, 429);
    assert.match(immediateResendData.error, /Wait before requesting another verification code/);
    assert.equal(Number.isInteger(immediateResendData.retryAfterSeconds), true);
    const unverifiedEmailDatabase = new Database(databasePath);
    try {
      assert.equal(unverifiedEmailDatabase.prepare(
        'SELECT email FROM users WHERE username = ?',
      ).get('unverifiedstudent').email, 'new-unverifiedstudent@example.test');
      unverifiedEmailDatabase.prepare(`
        UPDATE users SET email = NULL, email_verified = 0, verified_at = NULL
        WHERE username = ?
      `).run('unverifiedstudent');
    } finally {
      unverifiedEmailDatabase.close();
    }
    const browseWithoutEmailResponse = await request(url, '/home', {
      cookie: unverifiedStudentCookie,
    });
    assert.equal(browseWithoutEmailResponse.redirected, false);
    const adminDatabase = new Database(databasePath);
    try {
      const adminUser = adminDatabase.prepare(
        'SELECT id FROM users WHERE username = ?',
      ).get('radartestadmin');
      assert.ok(adminUser);
      assert.equal(adminDatabase.prepare(
        "UPDATE users SET role = 'admin' WHERE id = ?",
      ).run(adminUser.id).changes, 1);
    } finally {
      adminDatabase.close();
    }

    assert.equal((await request(url, '/admin')).status, 401);
    assert.equal((await request(url, '/admin', { cookie: studentCookie })).status, 403);
    assert.equal((await request(url, '/admin', { cookie: adminCookie })).status, 200);
    assert.equal((await request(url, '/find-expanding?lat=42.3&lng=-71&start=50&max=5000', {
      cookie: studentCookie,
    })).status, 405);
    assert.equal((await request(url, '/admin/reports', {
      cookie: studentCookie,
      adminToken,
    })).status, 403);
    assert.equal((await request(url, '/admin/audit', {
      cookie: studentCookie,
      adminToken,
    })).status, 403);
    assert.equal((await request(url, '/admin/reports', { cookie: adminCookie })).status, 401);
    assert.equal((await request(url, '/admin/audit', { cookie: adminCookie })).status, 401);
    assert.equal((await request(url, '/admin/reports', {
      cookie: adminCookie,
      adminToken: 'invalid-token',
    })).status, 403);
    assert.equal((await request(url, '/admin/audit', {
      cookie: adminCookie,
      adminToken,
    })).status, 200);

    const messageEvidenceName = 'evidence_00000000-0000-4000-8000-000000000001.jpg';
    const messageEvidenceDirectory = path.join(uploadsDirectory, 'moderation-evidence');
    fs.mkdirSync(messageEvidenceDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(messageEvidenceDirectory, messageEvidenceName),
      Buffer.from('private-message-evidence'),
    );
    const messageAuditDatabase = new Database(databasePath);
    let messageReportId;
    let messageId;
    let adminUserId;
    try {
      const users = messageAuditDatabase.prepare(`
        SELECT id, username FROM users
        WHERE username IN ('radartestadmin', 'radarstudent', 'activecreator')
      `).all();
      const userIds = new Map(users.map((user) => [user.username, user.id]));
      adminUserId = userIds.get('radartestadmin');
      assert.ok(adminUserId);
      const message = messageAuditDatabase.prepare(`
        INSERT INTO messages (
          from_user_id, sender_name, to_user_id, recipient_name, text, created_at
        ) VALUES (?, 'Active Creator', ?, 'Radar Student', ?, ?)
      `).run(
        userIds.get('activecreator'),
        userIds.get('radarstudent'),
        'private message audit sentinel',
        Date.now(),
      );
      messageId = Number(message.lastInsertRowid);
      const report = messageAuditDatabase.prepare(`
        INSERT INTO user_reports (
          reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, snapshot_json,
          evidence_path, created_at
        ) VALUES (?, 'Radar Student', 'message', ?, ?, 'Active Creator',
          'harassment', ?, ?, ?)
      `).run(
        userIds.get('radarstudent'),
        String(messageId),
        userIds.get('activecreator'),
        JSON.stringify({
          type: 'chat message',
          messages: [{
            senderId: userIds.get('activecreator'),
            senderName: 'Active Creator',
            text: 'private message audit sentinel',
            time: Date.now(),
          }],
        }),
        messageEvidenceName,
        Date.now(),
      );
      messageReportId = Number(report.lastInsertRowid);
    } finally {
      messageAuditDatabase.close();
    }

    const auditReadStartedAt = Date.now();
    const messageReportDetailResponse = await request(
      url,
      `/admin/reports/${messageReportId}`,
      { cookie: adminCookie, adminToken },
    );
    assert.equal(messageReportDetailResponse.status, 200);
    const messageReportDetail = (await readJson(messageReportDetailResponse)).report;
    assert.equal(
      messageReportDetail.snapshot.messages[0].text,
      'private message audit sentinel',
    );
    const messageEvidenceResponse = await request(
      url,
      `/admin/reports/${messageReportId}/evidence`,
      { cookie: adminCookie, adminToken },
    );
    assert.equal(messageEvidenceResponse.status, 200);
    assert.equal(
      Buffer.from(await messageEvidenceResponse.arrayBuffer()).toString(),
      'private-message-evidence',
    );
    const auditReadFinishedAt = Date.now();

    const adminIdentitySwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: adminCookie,
      body: { identityType: 'creator' },
    });
    assert.equal(adminIdentitySwitch.status, 403);
    const studentIdentitySwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: studentCookie,
      body: { identityType: 'creator' },
    });
    assert.equal(studentIdentitySwitch.status, 409);

    const refusedWithoutExpiry = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true },
    });
    assert.equal(refusedWithoutExpiry.status, 400);
    assert.match((await readJson(refusedWithoutExpiry)).error, /duration of 1, 3, or 8 hours/i);
    for (const duration of ['until_midnight', 'until_off']) {
      const refusedDuration = await request(url, '/api/availability', {
        method: 'POST',
        cookie: activeCreatorCookie,
        body: { available: true, duration },
      });
      assert.equal(refusedDuration.status, 400);
    }

    const makeAvailableBeforeSwitch = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(makeAvailableBeforeSwitch.status, 200);
    const firstAvailability = await readJson(makeAvailableBeforeSwitch);
    assert.equal(firstAvailability.available, true);
    assert.ok(firstAvailability.availableUntil > Date.now());
    assert.ok(firstAvailability.availableUntil <= Date.now() + 60 * 60 * 1000);
    let previousExpiry = firstAvailability.availableUntil;
    for (const [duration, expectedMs] of [
      ['3_hours', 3 * 60 * 60 * 1000],
      ['8_hours', 8 * 60 * 60 * 1000],
    ]) {
      const extended = await request(url, '/api/availability', {
        method: 'POST',
        cookie: activeCreatorCookie,
        body: { available: true, duration, extend: true },
      });
      assert.equal(extended.status, 200, await readText(extended));
      const extendedData = await readJson(extended);
      assert.ok(extendedData.availableUntil > previousExpiry);
      assert.ok(extendedData.availableUntil <= Date.now() + expectedMs);
      previousExpiry = extendedData.availableUntil;
    }
    const activeCreatorAccount = await request(url, '/api/me', {
      cookie: activeCreatorCookie,
    });
    assert.equal(activeCreatorAccount.status, 200);
    const activeCreatorAccountData = await readJson(activeCreatorAccount);
    assert.equal(activeCreatorAccountData.user.creatorProfile.available, true);
    assert.equal(
      activeCreatorAccountData.user.creatorProfile.availableUntil,
      previousExpiry,
    );
    const personalSwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { identityType: 'personal' },
    });
    assert.equal(personalSwitch.status, 200);
    const personalSwitchData = await readJson(personalSwitch);
    assert.equal(personalSwitchData.activeIdentity.type, 'personal');
    assert.equal(personalSwitchData.available, false);
    const personalAvailability = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true },
    });
    assert.equal(personalAvailability.status, 403);
    const creatorSwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { identityType: 'creator' },
    });
    assert.equal(creatorSwitch.status, 200);
    const creatorSwitchData = await readJson(creatorSwitch);
    assert.equal(creatorSwitchData.activeIdentity.businessName, 'activecreator Studio');
    assert.equal(creatorSwitchData.available, false);
    const refusedInactiveExtension = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true, duration: '1_hour', extend: true },
    });
    assert.equal(refusedInactiveExtension.status, 409);

    const ownNameCheck = await request(url, '/api/creator-profile/name-availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { businessName: '  activecreator Studio  ' },
    });
    assert.deepEqual(await readJson(ownNameCheck), { ok: true, available: true });
    const duplicateNameCheck = await request(url, '/api/creator-profile/name-availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { businessName: 'unavailablecreator Studio' },
    });
    assert.deepEqual(await readJson(duplicateNameCheck), { ok: true, available: false });
    const reservedNameCheck = await request(url, '/api/creator-profile/name-availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { businessName: '  VERIFIED  ' },
    });
    assert.deepEqual(await readJson(reservedNameCheck), { ok: true, available: false });

    const invalidCategory = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { businessName: 'activecreator Studio', category: 'Portraits' },
    });
    assert.equal(invalidCategory.status, 400);
    const invalidGear = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        businessName: 'activecreator Studio',
        category: 'Portrait',
        gear: ['Camera body', 'Telescope'],
      },
    });
    assert.equal(invalidGear.status, 400);

    const savedCreatorProfile = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        businessName: 'activecreator Studio',
        category: 'Portrait',
        hourlyRateMinor: 10000,
        gear: ['Camera body', 'Tripod'],
        acceptBookings: true,
      },
    });
    assert.equal(savedCreatorProfile.status, 200);
    const creatorSessionData = await request(url, '/api/me', {
      cookie: activeCreatorCookie,
    });
    const creatorAccount = (await readJson(creatorSessionData)).user;
    assert.equal(creatorAccount.creatorProfile.hourlyRateMinor, 10000);
    assert.equal(creatorAccount.creatorProfile.hourlyRate, 100);
    assert.deepEqual(creatorAccount.creatorProfile.gear, ['Camera body', 'Tripod']);

    const bookWithPrice = await request(url, '/book', {
      method: 'POST',
      cookie: studentCookie,
      body: {
        creatorId: creatorAccount.creatorProfile.id,
        date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
        time: '11:00',
        details: 'Portrait session with a rate',
      },
    });
    assert.equal(bookWithPrice.status, 201);
    const bookWithPriceBody = await readJson(bookWithPrice);

    const duplicateBook = await request(url, '/book', {
      method: 'POST',
      cookie: studentCookie,
      body: {
        creatorId: creatorAccount.creatorProfile.id,
        date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
        time: '11:00',
        details: 'Portrait session with a rate',
      },
    });
    assert.equal(duplicateBook.status, 409);

    const declineFirstBooking = await request(
      url,
      `/bookings/${bookWithPriceBody.booking.id}/respond`,
      {
        method: 'POST',
        cookie: activeCreatorCookie,
        body: { status: 'declined' },
      },
    );
    assert.equal(declineFirstBooking.status, 200);

    const clearCreatorRate = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        businessName: 'activecreator Studio',
        category: 'Portrait',
        hourlyRateMinor: null,
        acceptBookings: false,
      },
    });
    assert.equal(clearCreatorRate.status, 200);
    const enableBookingsWithoutPrice = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        businessName: 'activecreator Studio',
        category: 'Portrait',
        hourlyRateMinor: null,
        acceptBookings: true,
      },
    });
    assert.equal(enableBookingsWithoutPrice.status, 200);
    const bookingsWithoutPrice = await request(url, '/api/creator-profile/bookings', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { acceptBookings: true },
    });
    assert.equal(bookingsWithoutPrice.status, 200);
    const bookWithoutPrice = await request(url, '/book', {
      method: 'POST',
      cookie: studentCookie,
      body: {
        creatorId: creatorAccount.creatorProfile.id,
        date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
        time: '12:00',
        details: 'Portrait session without a rate',
      },
    });
    assert.equal(bookWithoutPrice.status, 201);
    const bookingWithoutPrice = await readJson(bookWithoutPrice);
    assert.equal(bookingWithoutPrice.booking.details, 'Portrait session without a rate');
    assert.doesNotMatch(
      JSON.stringify(bookingWithoutPrice),
      /payment|commission|amount|price|hourly/i,
    );

    const outOfRangePrice = await request(url, '/api/creator-profile', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        businessName: 'activecreator Studio',
        category: 'Portrait',
        hourlyRateMinor: 500_001,
      },
    });
    assert.equal(outOfRangePrice.status, 400);
    const paymentAttempt = await request(url, '/pay', {
      method: 'POST',
      cookie: studentCookie,
      body: {},
      origin: url,
    });
    assert.equal(paymentAttempt.status, 404);

    const personalPostSwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { identityType: 'personal' },
    });
    assert.equal(personalPostSwitch.status, 200);
    const studentAccount = (await readJson(await request(url, '/api/me', {
      cookie: studentCookie,
    }))).user;
    const studentMessage = await request(url, '/send-message', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        toIdentityId: studentAccount.personalIdentity.id,
        text: 'Personal identity chat',
      },
    });
    assert.equal(studentMessage.status, 201);
    const studentConversation = await request(
      url,
      `/messages?identityId=${studentAccount.personalIdentity.id}`,
      { cookie: activeCreatorCookie },
    );
    assert.equal(
      (await readJson(studentConversation)).messages[0].text,
      'Personal identity chat',
    );
    const photoRequired = await request(url, '/api/posts', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { caption: 'Photo required' },
    });
    assert.equal(photoRequired.status, 400);
    const invalidPostPreset = await request(url, '/api/posts', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { photo: profilePhoto, caption: 'Invalid preset', preset: 'unknown' },
    });
    assert.equal(invalidPostPreset.status, 400);
    const personalPost = await request(url, '/api/posts', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: {
        photo: profilePhoto,
        caption: 'Personal highlight',
        preset: 'golden-hour',
      },
    });
    assert.equal(personalPost.status, 201);
    assert.equal((await readJson(personalPost)).post.preset, 'golden-hour');
    const personalPosts = await request(url, '/api/profile/posts?identity=creator', {
      cookie: activeCreatorCookie,
    });
    assert.deepEqual(
      (await readJson(personalPosts)).posts.map((post) => post.caption),
      ['Personal highlight'],
    );
    const creatorPostSwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { identityType: 'creator' },
    });
    assert.equal(creatorPostSwitch.status, 200);
    const creatorPost = await request(url, '/api/posts', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { photo: profilePhoto, caption: 'Creator highlight' },
    });
    assert.equal(creatorPost.status, 201);
    const creatorPosts = await request(url, '/api/profile/posts', {
      cookie: activeCreatorCookie,
    });
    const creatorPostsData = await readJson(creatorPosts);
    assert.deepEqual(
      creatorPostsData.posts.map((post) => post.caption),
      ['Creator highlight'],
    );
    assert.deepEqual(
      Object.keys(creatorPostsData.posts[0].identity).sort(),
      ['businessName', 'category', 'id', 'photoUrl', 'username'].sort(),
    );
    assert.doesNotMatch(
      JSON.stringify(creatorPostsData.posts[0].identity),
      /email|userId|bio|hourlyRate|gear/i,
    );
    assert.notEqual(
      creatorPostsData.posts[0].identity.id,
      creatorAccount.id,
    );
    const postCounts = (await readJson(await request(url, '/api/me', {
      cookie: activeCreatorCookie,
    }))).user;
    assert.equal(postCounts.personalPostCount, 1);
    assert.equal(postCounts.creatorPostCount, 1);

    for (const cookie of [activeCreatorCookie, unavailableCreatorCookie]) {
      const response = await request(url, '/api/availability', {
        method: 'POST',
        cookie,
        body: { available: true, duration: '1_hour' },
      });
      assert.equal(response.status, 200);
      assert.doesNotMatch(await readText(response), /latitude|longitude|"lat"|"lng"/i);
    }

    const portfolioUpload = await request(url, '/upload', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { image: profilePhoto },
      origin: url,
    });
    assert.equal(portfolioUpload.status, 201, await readText(portfolioUpload));
    const portfolioUploadData = await readJson(portfolioUpload);
    const portfolioFileName = portfolioUploadData.photo.fileName;
    const studentGalleryResponse = await request(url, '/photos', { cookie: studentCookie });
    assert.equal(studentGalleryResponse.status, 200);
    const studentGallery = (await readJson(studentGalleryResponse)).photos;
    assert.equal(studentGallery.length, 1);
    assert.equal(studentGallery[0].creatorId, creatorAccount.creatorProfile.id);
    assert.equal(Object.hasOwn(studentGallery[0], 'locked'), false);

    const ownerGalleryResponse = await request(url, '/photos', { cookie: activeCreatorCookie });
    assert.equal(ownerGalleryResponse.status, 200);
    assert.equal((await readJson(ownerGalleryResponse)).photos.length, 1);
    const otherCreatorGalleryResponse = await request(url, '/photos', {
      cookie: unavailableCreatorCookie,
    });
    assert.equal(otherCreatorGalleryResponse.status, 200);
    assert.equal((await readJson(otherCreatorGalleryResponse)).photos.length, 0);

    const studentPhotoResponse = await request(
      url,
      `/uploads/${encodeURIComponent(portfolioFileName)}`,
      { cookie: studentCookie },
    );
    const ownerPhotoResponse = await request(
      url,
      `/uploads/${encodeURIComponent(portfolioFileName)}`,
      { cookie: activeCreatorCookie },
    );
    assert.equal(studentPhotoResponse.status, 200);
    assert.equal(ownerPhotoResponse.status, 200);
    const studentPhotoBytes = Buffer.from(await studentPhotoResponse.arrayBuffer());
    assert.deepEqual(
      Buffer.from(await ownerPhotoResponse.arrayBuffer()),
      studentPhotoBytes,
    );
    const otherCreatorPhotoResponse = await request(
      url,
      `/uploads/${encodeURIComponent(portfolioFileName)}`,
      { cookie: unavailableCreatorCookie },
    );
    assert.equal(otherCreatorPhotoResponse.status, 404);
    const unlockPhotoResponse = await request(url, '/unlock-photo', {
      method: 'POST',
      cookie: studentCookie,
      body: { fileName: portfolioFileName },
    });
    assert.equal(unlockPhotoResponse.status, 410);
    assert.match((await readJson(unlockPhotoResponse)).error, /not available/i);

    const studentToggle = await request(url, '/api/availability', {
      method: 'POST',
      cookie: studentCookie,
      body: { available: true },
    });
    assert.equal(studentToggle.status, 403);

    const unverifiedRadar = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: unverifiedStudentCookie,
      body: { latitude: 0, longitude: 0, start: 50, max: 200 },
    });
    // No server-validated position exists for this user yet, and caller-
    // supplied coordinates are ignored, so the search is refused.
    assert.equal(unverifiedRadar.status, 409);
    const unverifiedRadarBody = await readText(unverifiedRadar);
    assert.match(unverifiedRadarBody, /LOCATION_REQUIRED/);
    assert.doesNotMatch(unverifiedRadarBody, /latitude|longitude|"lat"|"lng"/i);
    const unverifiedMessages = await request(url, '/messages', {
      cookie: unverifiedStudentCookie,
    });
    assert.equal(unverifiedMessages.status, 403);
    const unverifiedSendMessage = await request(url, '/send-message', {
      method: 'POST',
      cookie: unverifiedStudentCookie,
      body: { toId: 1, text: 'Hello' },
    });
    assert.equal(unverifiedSendMessage.status, 403);
    const unverifiedBookings = await request(url, '/bookings', {
      cookie: unverifiedStudentCookie,
    });
    assert.equal(unverifiedBookings.status, 403);
    const unverifiedBook = await request(url, '/book', {
      method: 'POST',
      cookie: unverifiedStudentCookie,
      body: {},
    });
    assert.equal(unverifiedBook.status, 403);
    const resetResponse = await request(url, '/api/password-reset', {
      method: 'POST',
      body: { email: 'unverifiedstudent@example.test' },
    });
    assert.equal(resetResponse.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const resetDatabase = new Database(databasePath);
    try {
      assert.equal(resetDatabase.prepare(`
        SELECT COUNT(*) AS count
        FROM password_reset_tokens
        JOIN users ON users.id = password_reset_tokens.user_id
        WHERE users.email = ?
      `).get('unverifiedstudent@example.test').count, 0);
    } finally {
      resetDatabase.close();
    }
    const unverifiedDatabase = new Database(databasePath);
    try {
      assert.equal(unverifiedDatabase.prepare(
        "UPDATE users SET role = 'photographer' WHERE username = ?",
      ).run('unverifiedstudent').changes, 1);
    } finally {
      unverifiedDatabase.close();
    }
    const unverifiedAvailability = await request(url, '/api/availability', {
      method: 'POST',
      cookie: unverifiedStudentCookie,
      body: { available: true },
    });
    assert.equal(unverifiedAvailability.status, 403);

    const unauthenticated = io(url, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: { Origin: url },
    });
    const unauthenticatedError = new Promise((resolve) =>
      unauthenticated.once('connect_error', resolve));
    unauthenticated.connect();
    const authError = await unauthenticatedError;
    assert.equal(authError.data?.code, 'UNAUTHENTICATED');
    unauthenticated.close();

    let activeCreator = await connectSocket(url, activeCreatorCookie);
    const unavailableCreator = await connectSocket(url, unavailableCreatorCookie);
    const student = await connectSocket(url, studentCookie);
    const friendViewer = await connectSocket(url, friendViewerCookie);
    const stranger = await connectSocket(url, strangerCookie);
    const sameOriginStudent = await connectSocket(url, studentCookie, null);
    const unverifiedStudent = await connectSocket(url, unverifiedStudentCookie);
    sockets.push(
      activeCreator,
      unavailableCreator,
      student,
      friendViewer,
      stranger,
      sameOriginStudent,
      unverifiedStudent,
    );

    const enableBeforeIdentityChange = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(enableBeforeIdentityChange.status, 200);
    assert.deepEqual(await emitWithAck(activeCreator, 'location:update', {
      latitude: 0,
      longitude: 0,
      accuracy: 5,
    }), { ok: true });

    let disconnected = waitForSocketDisconnect(activeCreator);
    const personalIdentitySwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { identityType: 'personal' },
    });
    assert.equal(personalIdentitySwitch.status, 200);
    const personalIdentityData = await readJson(personalIdentitySwitch);
    assert.equal(personalIdentityData.available, false);
    await disconnected;

    const personalSocket = await connectSocket(url, activeCreatorCookie);
    await new Promise((resolve) => setTimeout(resolve, 5100));
    assert.deepEqual(await emitWithAck(personalSocket, 'location:update', {
      latitude: 0,
      longitude: 0,
    }), { ok: true });
    sockets.push(personalSocket);
    disconnected = waitForSocketDisconnect(personalSocket);
    const creatorIdentitySwitch = await request(url, '/api/identity', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { identityType: 'creator' },
    });
    assert.equal(creatorIdentitySwitch.status, 200);
    await disconnected;
    activeCreator = await connectSocket(url, activeCreatorCookie);
    sockets.push(activeCreator);
    const blockedAfterSwitchBack = await emitWithAck(activeCreator, 'location:update', {
      latitude: 0,
      longitude: 0,
      accuracy: 5,
    });
    assert.equal(blockedAfterSwitchBack.code, 'AVAILABILITY_REQUIRES_OPT_IN');
    const reenabledAvailability = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(reenabledAvailability.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 5100));

    assert.deepEqual(await emitWithAck(friendViewer, 'location:update', {
      latitude: 0,
      longitude: 0.0013,
      accuracy: 5,
    }), { ok: true });
    assert.deepEqual(await emitWithAck(stranger, 'location:update', {
      latitude: 0,
      longitude: 0.0013,
      accuracy: 5,
    }), { ok: true });

    const unverifiedLocation = await emitWithAck(unverifiedStudent, 'location:update', {
      latitude: 0,
      longitude: 0,
      accuracy: 5,
    });
    assert.deepEqual(unverifiedLocation, { ok: true });
    const unverifiedRadarResultsPromise = nextRadarResults(unverifiedStudent);
    unverifiedStudent.emit('radar:query', { radius: 50 });
    const unverifiedRadarResults = await unverifiedRadarResultsPromise;
    assert.equal(Array.isArray(unverifiedRadarResults.creators), true);

    const activeUpdate = await emitWithAck(activeCreator, 'location:update', {
      latitude: 0,
      longitude: 0,
      userId: 999,
    });
    assert.deepEqual(activeUpdate, { ok: true });
    const impossibleDeviceUpdate = await request(url, '/device', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { online: true, lat: 0, lng: 0.01 },
    });
    assert.equal(impossibleDeviceUpdate.status, 400);
    assert.match((await readJson(impossibleDeviceUpdate)).error, /Impossible location jump detected/);

    const overReportedAccuracyUpdate = await request(url, '/device', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { online: true, lat: 0, lng: 0.0015, accuracy: 1000 },
    });
    assert.equal(overReportedAccuracyUpdate.status, 400);
    assert.match(
      (await readJson(overReportedAccuracyUpdate)).error,
      /Impossible location jump detected/,
    );

    const impossibleSocketUpdate = await emitWithAck(activeCreator, 'location:update', {
      latitude: 0,
      longitude: 0.01,
      accuracy: 5,
    });
    assert.equal(impossibleSocketUpdate.code, 'IMPOSSIBLE_LOCATION_JUMP');
    assert.equal(activeCreator.connected, true);
    const rejectedUpdateLimit = await request(url, '/device', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { online: true, lat: 0, lng: 0.01 },
    });
    assert.equal(rejectedUpdateLimit.status, 429);
    assert.match((await readJson(rejectedUpdateLimit)).error, /Too many rejected location updates/);
    await new Promise((resolve) => setTimeout(resolve, 5100));
    const acceptedAfterRejectedJump = await emitWithAck(activeCreator, 'location:update', {
      latitude: 0,
      longitude: 0,
      accuracy: 5,
    });
    assert.deepEqual(acceptedAfterRejectedJump, { ok: true });

    const unavailableUpdate = await emitWithAck(unavailableCreator, 'location:update', {
      latitude: 0,
      longitude: 0,
    });
    assert.deepEqual(unavailableUpdate, { ok: true });

    const disableResponse = await request(url, '/api/availability', {
      method: 'POST',
      cookie: unavailableCreatorCookie,
      body: { available: false },
    });
    assert.equal(disableResponse.status, 200);

    const showStudentOnMap = await request(url, '/api/map-visibility', {
      method: 'POST',
      cookie: studentCookie,
      body: { visible: true },
      origin: url,
    });
    assert.equal(showStudentOnMap.status, 403);
    const studentLocation = await emitWithAck(student, 'location:update', {
      latitude: 0,
      longitude: 0.0013,
    });
    assert.deepEqual(studentLocation, { ok: true });

    const studentSearchPromise = nextRadarResults(activeCreator);
    activeCreator.emit('radar:query', { radius: 50 });
    const studentSearch = await studentSearchPromise;
    assert.deepEqual(studentSearch.students, []);
    const hiddenStudentsPromise = nextRadarResults(activeCreator);
    activeCreator.emit('radar:query', {
      radius: 200,
      searchId: studentSearch.searchId,
    });
    const hiddenStudents = await hiddenStudentsPromise;
    assert.deepEqual(hiddenStudents.students, []);
    assert.doesNotMatch(JSON.stringify(hiddenStudents), /radarstudent|latitude|longitude|"lat"|"lng"/i);

    const hiddenSearchPromise = nextRadarResults(friendViewer);
    friendViewer.emit('radar:query', { radius: 50, filter: 'friends' });
    const hiddenSearch = await hiddenSearchPromise;
    assert.deepEqual(hiddenSearch.students, [], 'Hidden students stay hidden from friends');

    const oneHourStartedAt = Date.now();
    const sharingOneHour = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: '1_hour' },
      origin: url,
    });
    const oneHourSharing = await readJson(sharingOneHour);
    assert.equal(sharingOneHour.status, 200);
    assert.equal(oneHourSharing.sharingMode, 'friends');
    assert.ok(oneHourSharing.sharingExpiresAt >= oneHourStartedAt + 60 * 60 * 1000 - 1000);
    assert.ok(oneHourSharing.sharingExpiresAt <= oneHourStartedAt + 60 * 60 * 1000 + 1000);

    const sharingUntilMidnight = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: 'until_midnight' },
      origin: url,
    });
    assert.equal(sharingUntilMidnight.status, 400);
    assert.match(JSON.stringify(await readJson(sharingUntilMidnight)), /1, 3, or 8 hours/);

    const sharingUntilOff = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: 'until_off' },
      origin: url,
    });
    assert.equal(sharingUntilOff.status, 400);
    assert.match(JSON.stringify(await readJson(sharingUntilOff)), /1, 3, or 8 hours/);

    const missingDuration = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends' },
      origin: url,
    });
    assert.equal(missingDuration.status, 400);

    const threeHoursStartedAt = Date.now();
    const threeHoursResponse = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: '3_hours' },
      origin: url,
    });
    assert.equal(threeHoursResponse.status, 200);
    const threeHoursSharing = await readJson(threeHoursResponse);
    assert.ok(threeHoursSharing.sharingExpiresAt >= threeHoursStartedAt + 3 * 60 * 60 * 1000 - 1000);
    assert.ok(threeHoursSharing.sharingExpiresAt <= threeHoursStartedAt + 3 * 60 * 60 * 1000 + 1000);

    const eightHoursStartedAt = Date.now();
    const eightHoursResponse = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: '8_hours' },
      origin: url,
    });
    assert.equal(eightHoursResponse.status, 200);
    const eightHoursSharing = await readJson(eightHoursResponse);
    assert.ok(eightHoursSharing.sharingExpiresAt >= eightHoursStartedAt + 8 * 60 * 60 * 1000 - 1000);
    assert.ok(eightHoursSharing.sharingExpiresAt <= eightHoursStartedAt + 8 * 60 * 60 * 1000 + 1000);

    // Reciprocal visibility: the friend viewer is hidden, so they receive no
    // friends even though the Student is sharing — but Available Creators
    // are still visible to a hidden viewer.
    const hiddenViewerPromise = nextRadarResults(friendViewer);
    friendViewer.emit('radar:query', { radius: 50, filter: 'friends' });
    assert.deepEqual(
      (await hiddenViewerPromise).students,
      [],
      'a hidden Student receives no friends in radar results',
    );
    const hiddenCreatorResponse = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: {
        latitude: 0,
        longitude: 0.0013,
        start: 50,
        max: 200,
        filter: 'creators',
      },
      origin: url,
    });
    assert.equal(hiddenCreatorResponse.status, 200);
    const hiddenCreatorResults = await readJson(hiddenCreatorResponse);
    assert.deepEqual(
      hiddenCreatorResults.photographers.map((creator) => creator.businessName),
      ['activecreator Studio'],
      'a hidden Student still receives Available creators',
    );

    const friendViewerSharing = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: { mode: 'friends', duration: '3_hours' },
      origin: url,
    });
    assert.equal(friendViewerSharing.status, 200);

    const friendResultsPromise = nextRadarResults(friendViewer);
    friendViewer.emit('radar:query', { radius: 50, filter: 'friends' });
    const friendResults = await friendResultsPromise;
    assert.equal(friendResults.students.length, 1);
    const identityDatabase = new Database(databasePath);
    let expectedStudentProfileId;
    try {
      expectedStudentProfileId = identityDatabase.prepare(`
        SELECT p.id
        FROM profile_identities p
        JOIN users u ON u.id = p.account_id
        WHERE u.username = 'radarstudent' AND p.identity_type = 'personal'
      `).get().id;
    } finally {
      identityDatabase.close();
    }
    assert.deepEqual(
      {
        id: friendResults.students[0].id,
        roleBadge: friendResults.students[0].roleBadge,
        displayName: friendResults.students[0].displayName,
        ringBand: friendResults.students[0].ringBand,
      },
      {
        id: expectedStudentProfileId,
        roleBadge: 'Student',
        displayName: 'Test radarstudent',
        ringBand: 50,
      },
    );
    assert.doesNotMatch(
      JSON.stringify(friendResults.students),
      /latitude|longitude|"lat"|"lng"|exactDistance|updatedAt|angle|email|phone|location|uid|userId/i,
    );
    const hideStudentUpdatePromise = nextRadarResults(friendViewer, 'radar:update');
    const hideStudentResponse = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'ghost' },
      origin: url,
    });
    assert.deepEqual(await readJson(hideStudentResponse), {
      ok: true,
      sharingMode: 'ghost',
      sharingExpiresAt: null,
    });
    assert.deepEqual(
      (await hideStudentUpdatePromise).students,
      [],
      'turning sharing off removes the Student from live radar updates',
    );
    const reshareUpdatePromise = nextRadarResults(friendViewer, 'radar:update');
    const reshareResponse = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: '3_hours' },
      origin: url,
    });
    assert.equal(reshareResponse.status, 200);
    assert.equal((await reshareUpdatePromise).students.length, 1);

    // Expiry removes the Student from the friend's radar on the next cleanup
    // broadcast, with no stale dot.
    const expiryUpdatePromise = nextRadarResults(friendViewer, 'radar:update');
    const expiryDatabase = new Database(databasePath);
    try {
      expiryDatabase.prepare(`
        UPDATE profile_identities SET sharing_expires_at = ?
        WHERE identity_type = 'personal' AND account_id = (
          SELECT id FROM users WHERE username = 'radarstudent'
        )
      `).run(Date.now() + 1500);
    } finally {
      expiryDatabase.close();
    }
    assert.deepEqual(
      (await expiryUpdatePromise).students,
      [],
      'sharing expiry removes the Student from live radar updates',
    );
    const expiredFriendHttpResponse = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: {
        latitude: 0,
        longitude: 0.0013,
        start: 50,
        max: 200,
        filter: 'friends',
      },
      origin: url,
    });
    assert.equal(expiredFriendHttpResponse.status, 200);
    assert.deepEqual((await readJson(expiredFriendHttpResponse)).students, []);
    const expiredStudentSearchPromise = nextRadarResults(student);
    student.emit('radar:query', { radius: 50, filter: 'friends' });
    const expiredStudentSearch = await expiredStudentSearchPromise;
    assert.deepEqual(
      expiredStudentSearch.students,
      [],
      'an expired Student cannot see friends on their own radar',
    );
    const reshareAfterExpiry = await request(url, '/api/map-sharing', {
      method: 'POST',
      cookie: studentCookie,
      body: { mode: 'friends', duration: '3_hours' },
      origin: url,
    });
    assert.equal(reshareAfterExpiry.status, 200);

    const widenedFilterPromise = new Promise((resolve) =>
      friendViewer.once('radar:error', resolve));
    friendViewer.emit('radar:query', {
      radius: 100,
      searchId: friendResults.searchId,
      filter: 'all',
    });
    assert.equal((await widenedFilterPromise).code, 'INVALID_FILTER');

    // Refresh validated socket positions so the HTTP fallback (which now
    // ignores caller-supplied coordinates) searches from them.
    assert.deepEqual(await emitWithAck(friendViewer, 'location:update', {
      latitude: 0,
      longitude: 0.0013,
      accuracy: 5,
    }), { ok: true });
    assert.deepEqual(await emitWithAck(stranger, 'location:update', {
      latitude: 0,
      longitude: 0.0013,
      accuracy: 5,
    }), { ok: true });
    const friendHttpResults = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: {
        latitude: 0,
        longitude: 0.0013,
        start: 50,
        max: 200,
        filter: 'friends',
      },
      origin: url,
    });
    assert.equal(friendHttpResults.status, 200);
    const friendHttpBody = await readJson(friendHttpResults);
    assert.equal(friendHttpBody.students.length, 1);
    assert.doesNotMatch(
      JSON.stringify(friendHttpBody.students),
      /latitude|longitude|"lat"|"lng"|exactDistance|email|phone|location/i,
    );

    const creatorFilterResponse = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: {
        latitude: 0,
        longitude: 0.0013,
        start: 50,
        max: 200,
        filter: 'creators',
      },
      origin: url,
    });
    assert.equal(creatorFilterResponse.status, 200);
    assert.deepEqual((await readJson(creatorFilterResponse)).students, []);

    const strangerResults = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: strangerCookie,
      body: {
        latitude: 0,
        longitude: 0.0013,
        start: 50,
        max: 200,
        filter: 'all',
      },
      origin: url,
    });
    assert.equal(strangerResults.status, 200);
    assert.deepEqual((await readJson(strangerResults)).students, []);

    const friendListResponse = await request(url, '/api/friends', {
      cookie: friendViewerCookie,
    });
    const friendList = await readJson(friendListResponse);
    const studentUid = friendList.friends.find(
      (friend) => friend.username === '@radarstudent',
    )?.otherUserId;
    assert.ok(studentUid);
    const removeFriendUpdatePromise = nextRadarResults(friendViewer, 'radar:update');
    const removeFriendResponse = await request(
      url,
      `/api/friends/${studentUid}/remove`,
      { method: 'POST', body: {}, cookie: friendViewerCookie, origin: url },
    );
    assert.equal(removeFriendResponse.status, 200);
    assert.deepEqual(
      (await removeFriendUpdatePromise).students,
      [],
      'unfriending removes the Student from live radar updates immediately',
    );

    const renewedRequest = await request(url, '/api/friends/requests', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: { username: 'radarstudent' },
      origin: url,
    });
    assert.equal(renewedRequest.status, 200);
    const studentRequestsResponse = await request(url, '/api/friends', {
      cookie: studentCookie,
    });
    const studentRequests = await readJson(studentRequestsResponse);
    const friendUid = studentRequests.incomingRequests[0]?.otherUserId;
    assert.ok(friendUid);
    const acceptRenewedRequest = await request(
      url,
      `/api/friends/requests/${friendUid}/accept`,
      { method: 'POST', body: {}, cookie: studentCookie, origin: url },
    );
    assert.equal(acceptRenewedRequest.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 5100));
    const restoredFriendUpdatePromise = nextRadarResults(friendViewer, 'radar:update');
    assert.deepEqual(await emitWithAck(student, 'location:update', {
      latitude: 0,
      longitude: 0.0013,
    }), { ok: true });
    assert.equal((await restoredFriendUpdatePromise).students.length, 1);

    const blockFriendUpdatePromise = nextRadarResults(friendViewer, 'radar:update');
    const blockStudentResponse = await request(url, '/api/settings/blocks', {
      method: 'POST',
      cookie: friendViewerCookie,
      body: { userId: studentUid },
      origin: url,
    });
    assert.equal(blockStudentResponse.status, 200);
    assert.deepEqual(
      (await blockFriendUpdatePromise).students,
      [],
      'blocking removes the Student from live radar updates immediately',
    );

    const firstRadiusResultsPromise = nextRadarResults(student);
    student.emit('radar:query', { radius: 50 });
    const firstRadiusResults = await firstRadiusResultsPromise;
    assert.deepEqual(firstRadiusResults.creators, []);
    assert.equal(typeof firstRadiusResults.searchId, 'string');

    const secondRadiusResultsPromise = nextRadarResults(student);
    student.emit('radar:query', {
      radius: 100,
      searchId: firstRadiusResults.searchId,
    });
    const secondRadiusResults = await secondRadiusResultsPromise;
    assert.deepEqual(secondRadiusResults.creators, []);

    const duplicateContinuationPromise = new Promise((resolve) =>
      student.once('radar:error', resolve));
    student.emit('radar:query', {
      radius: 100,
      searchId: firstRadiusResults.searchId,
    });
    const duplicateContinuation = await duplicateContinuationPromise;
    assert.equal(duplicateContinuation.code, 'RATE_LIMITED');
    assert.equal(
      duplicateContinuation.error,
      "You're searching a little quickly. Please wait a moment, then try again.",
    );

    const socketResultsPromise = nextRadarResults(student);
    student.emit('radar:query', {
      radius: 200,
      searchId: firstRadiusResults.searchId,
    });
    const socketResults = await socketResultsPromise;
    assert.deepEqual(
      socketResults.creators.map((creator) => creator.businessName),
      ['activecreator Studio'],
    );
    assert.equal(socketResults.creators[0].distance, 200);
    assert.notEqual(socketResults.creators[0].id, 999);
    assert.doesNotMatch(JSON.stringify(socketResults), /latitude|longitude|"lat"|"lng"/i);
    assert.deepEqual(
      Object.keys(socketResults.creators[0]).sort(),
      [
        'acceptBookings', 'angle', 'availableUntil', 'businessName', 'category',
        'distance', 'hourlyRate', 'id', 'photoUrl', 'username',
      ].sort(),
    );
    assert.equal(socketResults.creators[0].acceptBookings, true);
    assert.equal(socketResults.creators[0].hourlyRate, 0);
    const publicCreator = socketResults.creators[0];
    assert.notEqual(publicCreator.id, 1);
    assert.equal(publicCreator.username, 'activecreator');
    assert.equal(publicCreator.email, undefined);
    assert.equal(publicCreator.userId, undefined);

    const forbiddenOrigin = io(url, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: { Origin: 'https://attacker.example' },
    });
    const forbiddenOriginError = new Promise((resolve) =>
      forbiddenOrigin.once('connect_error', resolve));
    forbiddenOrigin.connect();
    assert.ok(await forbiddenOriginError);
    forbiddenOrigin.close();

    // Refresh the student's validated socket position at the creator's
    // location (waiting out the impossible-jump speed check); the HTTP
    // fallback searches from it and ignores the coordinates in the body.
    await new Promise((resolve) => setTimeout(resolve, 10100));
    assert.deepEqual(await emitWithAck(student, 'location:update', {
      latitude: 0,
      longitude: 0.0001,
      accuracy: 5,
    }), { ok: true });
    const fallbackResponse = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: studentCookie,
      body: { latitude: 0, longitude: 0.0001, start: 50, max: 200 },
    });
    assert.equal(fallbackResponse.status, 200);
    const fallbackBody = await readJson(fallbackResponse);
    assert.deepEqual(
      fallbackBody.photographers.map((creator) => creator.businessName),
      ['activecreator Studio'],
    );
    assert.doesNotMatch(JSON.stringify(fallbackBody), /latitude|longitude|"lat"|"lng"/i);
    assert.equal(fallbackBody.photographers[0].distance, 50);
    assert.equal(fallbackBody.photographers[0].acceptBookings, true);
    assert.equal(fallbackBody.photographers[0].hourlyRate, 0);

    const coordinateQueryResponse = await request(
      url,
      '/find-expanding?latitude=0&longitude=0.0001',
      {
        method: 'POST',
        cookie: studentCookie,
        body: { latitude: 0, longitude: 0.0001 },
      },
    );
    assert.equal(coordinateQueryResponse.status, 400);

    const legacyFallbackResponse = await request(
      url,
      '/find-expanding?lat=0&lng=0.0001&start=50&max=200',
      { cookie: studentCookie },
    );
    assert.equal(legacyFallbackResponse.status, 405);

    const searchesAlreadyMade = 3; // Includes the expired Student sharing check.
    const remainingAllowedSearches = MAX_RADAR_SEARCHES_PER_HOUR - searchesAlreadyMade;
    for (let count = 0; count < remainingAllowedSearches; count += 1) {
      const allowedSearch = await request(url, '/find-expanding', {
        method: 'POST',
        cookie: studentCookie,
        body: { latitude: 0, longitude: 0.0001 },
      });
      assert.equal(allowedSearch.status, 200);
    }
    const limitedSearch = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: studentCookie,
      body: { latitude: 0, longitude: 0.0001 },
    });
    assert.equal(limitedSearch.status, 429);

    const radarLimitPromise = new Promise((resolve) =>
      student.once('radar:error', resolve));
    student.emit('radar:query', { radius: 50 });
    assert.equal((await radarLimitPromise).code, 'RATE_LIMITED');

    const noCreatorResultsPromise = nextRadarResults(student, 'radar:update');
    const disableActive = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: false },
    });
    assert.equal(disableActive.status, 200);
    const noCreatorResults = await noCreatorResultsPromise;
    assert.equal(noCreatorResults.creators.length, 0);
    assert.doesNotMatch(JSON.stringify(noCreatorResults), /latitude|longitude|"lat"|"lng"/i);

    const deviceResponse = await request(url, '/device', {
      method: 'POST',
      cookie: unavailableCreatorCookie,
      body: { online: false },
    });
    assert.equal(deviceResponse.status, 200);
    assert.doesNotMatch(await readText(deviceResponse), /latitude|longitude|"lat"|"lng"/i);

    const adminAuditResponse = await request(url, '/admin/audit', {
      cookie: adminCookie,
      adminToken,
    });
    assert.equal(adminAuditResponse.status, 200);
    const adminAudit = await readJson(adminAuditResponse);
    assert.deepEqual(Object.keys(adminAudit), ['entries']);
    assert.doesNotMatch(JSON.stringify(adminAudit), /latitude|longitude|"lat"|"lng"/i);

    let adminLimitResponse;
    for (let count = 0; count < 65; count += 1) {
      adminLimitResponse = await request(url, '/admin/audit', {
        cookie: adminCookie,
        adminToken,
      });
      if (adminLimitResponse.status === 429) break;
    }
    assert.equal(adminLimitResponse.status, 429);

    const photosResponse = await request(url, '/photos', { cookie: studentCookie });
    assert.equal(photosResponse.status, 200);
    assert.doesNotMatch(await readText(photosResponse), /latitude|longitude|"lat"|"lng"/i);

    const makeVisibleBeforeUnverify = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(makeVisibleBeforeUnverify.status, 200);
    const creatorGoneUpdate = waitForCreatorGone(friendViewer, publicCreator.id);
    const creatorExpiryNotice = waitForSocketEvent(activeCreator, 'availability:expired');
    const creatorExpiryDatabase = new Database(databasePath);
    try {
      assert.equal(creatorExpiryDatabase.prepare(`
        UPDATE creator_profiles
        SET available_until = ?
        WHERE user_id = (SELECT id FROM users WHERE username = 'activecreator')
      `).run(Date.now() + 1200).changes, 1);
    } finally {
      creatorExpiryDatabase.close();
    }
    const [expiredCreatorRadar] = await Promise.all([
      creatorGoneUpdate,
      creatorExpiryNotice,
    ]);
    assert.equal(
      expiredCreatorRadar.creators.some((creator) => creator.id === publicCreator.id),
      false,
    );
    assert.doesNotMatch(
      JSON.stringify(expiredCreatorRadar),
      /latitude|longitude|"lat"|"lng"/i,
    );
    const expiredCreatorHttp = await request(url, '/active-photographers', {
      cookie: studentCookie,
    });
    assert.equal(expiredCreatorHttp.status, 200);
    assert.equal(
      (await readJson(expiredCreatorHttp)).some((creator) => creator.id === publicCreator.id),
      false,
    );
    const expiredCreatorDatabase = new Database(databasePath);
    try {
      assert.deepEqual(expiredCreatorDatabase.prepare(`
        SELECT available, available_until FROM creator_profiles
        WHERE user_id = (SELECT id FROM users WHERE username = 'activecreator')
      `).get(), { available: 0, available_until: null });
    } finally {
      expiredCreatorDatabase.close();
    }
    const expiredCreatorAccount = await request(url, '/api/me', {
      cookie: activeCreatorCookie,
    });
    assert.equal(expiredCreatorAccount.status, 200);
    const expiredCreatorAccountData = await readJson(expiredCreatorAccount);
    assert.equal(expiredCreatorAccountData.user.creatorProfile.available, false);
    assert.equal(expiredCreatorAccountData.user.creatorProfile.availableUntil, null);

    const makeVisibleForUnverify = await request(url, '/api/availability', {
      method: 'POST',
      cookie: activeCreatorCookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(makeVisibleForUnverify.status, 200);
    const revokeCreatorVerification = new Database(databasePath);
    try {
      assert.equal(revokeCreatorVerification.prepare(`
        UPDATE users SET email_verified = 0, verified_at = NULL
        WHERE username = ?
      `).run('activecreator').changes, 1);
    } finally {
      revokeCreatorVerification.close();
    }
    const radarAfterUnverify = await request(url, '/active-photographers', {
      cookie: studentCookie,
    });
    assert.equal(radarAfterUnverify.status, 200);
    assert.deepEqual(await readJson(radarAfterUnverify), []);

    assert.doesNotMatch(output, /private message audit sentinel|private-message-evidence/);
    const auditLogRecords = output.split(/\r?\n/)
      .filter((line) => line.includes('[ADMIN_AUDIT]') &&
        line.includes('"action":"messages.read"'))
      .map((line) => JSON.parse(
        line.slice(line.indexOf('[ADMIN_AUDIT]') + '[ADMIN_AUDIT]'.length).trim(),
      ));
    assert.equal(auditLogRecords.length, 2);
    assert.ok(auditLogRecords.every((entry) =>
      entry.adminId === adminUserId &&
      entry.reportId === messageReportId &&
      entry.action === 'messages.read' &&
      entry.targetType === 'message' &&
      entry.targetId === String(messageId) &&
      entry.createdAt >= auditReadStartedAt &&
      entry.createdAt <= auditReadFinishedAt));
    const auditVerificationDatabase = new Database(databasePath);
    try {
      const auditEntries = auditVerificationDatabase.prepare(`
        SELECT admin_id, report_id, action, target_type, target_id, reason, created_at
        FROM moderation_audit_log
        WHERE report_id = ? AND action = 'messages.read'
        ORDER BY id
      `).all(messageReportId);
      assert.equal(auditEntries.length, 2);
      assert.ok(auditEntries.every((entry) =>
        entry.admin_id === adminUserId &&
        entry.target_type === 'message' &&
        entry.target_id === String(messageId) &&
        entry.reason === 'Admin read reported message.' &&
        entry.created_at >= auditReadStartedAt &&
        entry.created_at <= auditReadFinishedAt));
    } finally {
      auditVerificationDatabase.close();
    }
    assert.doesNotMatch(output, /0\.0001/);
  } finally {
    for (const socket of sockets) socket.close();
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once('exit', resolve);
    });
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(databaseDirectory);
    removeIsolatedTestDirectory(uploadsDirectory);
  }
});
