'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const Database = require('better-sqlite3');
const { newSessionId } = require('../auth');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');
const { readJson, readText } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');
const migrationName = 'personal_account_friendships_v1';
const radarMigrationName = 'friends_radar_sharing_and_declines_v1';
const sharingExpiryMigrationName = 'personal_sharing_future_expiry_v2';
const friendRequestCooldownMs = 7 * 24 * 60 * 60 * 1000;
const genericRequestMessage = 'If that person can be added, we sent a request.';

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) =>
    listener.close((error) => error ? reject(error) : resolve()));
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
  origin = url,
  forwardedFor,
} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function insertAccount(database, {
  username,
  role = 'client',
  displayName = username,
  creator = false,
  ageConfirmed = true,
  emailVerified = true,
  suspended = false,
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot, phone
    ) VALUES (?, ?, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', 'test-hash', ?, ?, ?)
  `).run(
    username,
    `${username}@example.test`,
    emailVerified ? 1 : 0,
    ageConfirmed ? Date.now() : null,
    Date.now(),
    Date.now(),
    role,
    displayName,
    `+233000${username.length}`,
  ).lastInsertRowid);
  const personalIdentityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, 'personal')
  `).run(userId).lastInsertRowid);
  let creatorIdentityId = null;
  if (creator) {
    creatorIdentityId = Number(database.prepare(`
      INSERT INTO profile_identities (account_id, identity_type)
      VALUES (?, 'creator')
    `).run(userId).lastInsertRowid);
    database.prepare(`
      INSERT INTO creator_profiles (
        identity_id, user_id, business_name, business_name_key, profile_photo,
        category, bio, hourly_rate, accept_bookings, gear
      ) VALUES (?, ?, ?, ?, '', 'Portrait', '', 10000, 1, '[]')
    `).run(creatorIdentityId, userId, `${displayName} Studio`, `${username} studio`);
  }
  const sessionId = newSessionId();
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, personalIdentityId, Date.now() + 60 * 60 * 1000);
  let creatorCookie = null;
  if (creatorIdentityId) {
    const creatorSessionId = newSessionId();
    database.prepare(`
      INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
      VALUES (?, ?, ?, ?)
    `).run(creatorSessionId, userId, creatorIdentityId, Date.now() + 60 * 60 * 1000);
    creatorCookie = `gpc_sid=${creatorSessionId}`;
  }
  if (suspended) {
    database.prepare(`
      INSERT INTO account_suspensions (user_id, reason, suspended_at, ends_at)
      VALUES (?, 'test suspension', ?, NULL)
    `).run(userId, Date.now() - 1000);
  }
  return {
    userId,
    personalIdentityId,
    creatorIdentityId,
    cookie: `gpc_sid=${sessionId}`,
    creatorCookie,
  };
}

function insertPendingFriendship(database, requesterId, receiverId) {
  const [userLowId, userHighId] = [requesterId, receiverId].sort((a, b) => a - b);
  const now = Date.now();
  database.prepare(`
    INSERT INTO friendships (
      user_low_id, user_high_id, requester_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, 'pending', ?, ?)
  `).run(userLowId, userHighId, requesterId, now, now);
}

function sendAccountRequest(url, cookie, username, extra = {}) {
  return request(url, '/api/friends/requests', {
    method: 'POST',
    body: { username },
    cookie,
    ...extra,
  });
}

test('Friends API enforces personal-only privacy, actions, blocks, limits, and migration', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const testDirectory = createIsolatedTestDirectory('gpc-friends-');
  const databasePath = path.join(testDirectory, 'friends.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-friends-uploads-');
  const legacySetup = spawnSync(process.execPath, ['-e', `
    const store = require(${JSON.stringify(path.join(root, 'db.js'))});
    const legacyUserId = store.insertUser({
      username: 'friends-legacy-user',
      email: 'friends-legacy-user@example.test',
      password_hash: 'legacy-hash',
      role: 'client',
      spot: 'Legacy user',
      phone: '',
    });
    store.db.prepare(\`
      UPDATE users SET email_verified = 1, age_confirmed_at = ?, privacy_policy_accepted_at = ?
      WHERE id = ?
    \`).run(Date.now(), Date.now(), legacyUserId);
    store.db.exec('DROP TRIGGER IF EXISTS personal_sharing_expiry_insert_guard; DROP TRIGGER IF EXISTS personal_sharing_expiry_update_guard;');
    store.db.prepare(\`
      UPDATE profile_identities
      SET sharing_mode = 'friends', sharing_expires_at = NULL
      WHERE account_id = ? AND identity_type = 'personal'
    \`).run(legacyUserId);
    store.db.prepare('DELETE FROM schema_migrations WHERE name = ?')
      .run(${JSON.stringify(sharingExpiryMigrationName)});
    store.db.exec('DROP TABLE friendships');
    store.db.prepare('DELETE FROM schema_migrations WHERE name = ?').run(${JSON.stringify(migrationName)});
    store.db.close();
  `], {
    cwd: root,
    env: { ...process.env, GPC_DB_PATH: databasePath },
    encoding: 'utf8',
  });
  assert.equal(legacySetup.status, 0, legacySetup.stderr || legacySetup.stdout);
  assert.ok(fs.existsSync(databasePath));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      NODE_ENV: 'development',
      EMAIL_PROVIDER: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TRUSTED_PROXY_IPS: '127.0.0.1',
      EMAIL_VERIFICATION_HMAC_KEY: 'friends-integration-secret-at-least-32-bytes',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  let database;

  try {
    try {
      await waitForServer(url, child);
    } catch (error) {
      if (child.exitCode === null && output.includes('TheUniGallery server running on port')) {
        t.skip(`Local HTTP access was unavailable: ${error.message}`);
        return;
      }
      throw new Error(`${error.message}\n${output}`);
    }

    database = new Database(databasePath);
    database.pragma('foreign_keys = ON');
    assert.ok(database.prepare(
      'SELECT 1 FROM users WHERE username = ?',
    ).get('friends-legacy-user'), 'migration preserves existing user data');
    assert.ok(database.prepare(
      'SELECT 1 FROM schema_migrations WHERE name = ?',
    ).get(migrationName), 'migration records successful completion');
    assert.ok(database.prepare(
      'SELECT 1 FROM schema_migrations WHERE name = ?',
    ).get(radarMigrationName), 'radar migration records successful completion');
    assert.ok(database.prepare(
      'SELECT 1 FROM schema_migrations WHERE name = ?',
    ).get(sharingExpiryMigrationName),
    'future sharing expiry migration records successful completion');
    const legacySharing = database.prepare(`
      SELECT p.sharing_mode, p.sharing_expires_at
      FROM profile_identities p
      JOIN users u ON u.id = p.account_id
      WHERE u.username = 'friends-legacy-user' AND p.identity_type = 'personal'
    `).get();
    assert.equal(legacySharing.sharing_mode, 'ghost');
    assert.equal(legacySharing.sharing_expires_at, null);
    assert.ok(
      output.includes('[DB] Personal sharing expiry migration hid 1 profile(s).'),
      'the migration reports the number of no-expiry profiles hidden',
    );
    const legacyIdentity = database.prepare(`
      SELECT p.id
      FROM profile_identities p
      JOIN users u ON u.id = p.account_id
      WHERE u.username = 'friends-legacy-user' AND p.identity_type = 'personal'
    `).get();
    assert.throws(() => database.prepare(`
      UPDATE profile_identities
      SET sharing_mode = 'friends', sharing_expires_at = NULL
      WHERE id = ?
    `).run(legacyIdentity.id), /Friends sharing requires a future expiry/);
    assert.throws(() => database.prepare(`
      UPDATE profile_identities
      SET sharing_mode = 'friends', sharing_expires_at = ?
      WHERE id = ?
    `).run(Date.now() - 1000, legacyIdentity.id),
    /Friends sharing requires a future expiry/);
    const migrationRerun = spawnSync(process.execPath, ['-e', `
      const store = require(${JSON.stringify(path.join(root, 'db.js'))});
      store.db.close();
    `], {
      cwd: root,
      env: { ...process.env, GPC_DB_PATH: databasePath },
      encoding: 'utf8',
    });
    assert.equal(
      migrationRerun.status,
      0,
      migrationRerun.stderr || migrationRerun.stdout,
    );
    assert.doesNotMatch(
      migrationRerun.stdout,
      /Personal sharing expiry migration hid/,
      'rerunning the migration does not mutate rows again',
    );
    assert.ok(database.pragma('table_info(profile_identities)')
      .some((column) => column.name === 'sharing_mode'));
    assert.ok(database.prepare(`
      SELECT 1 FROM sqlite_master
      WHERE type = 'table' AND name = 'declined_friend_requests'
    `).get());
    assert.ok(output.includes('[DB] Created pre-migration backup:'));

    const accounts = {
      alice: insertAccount(database, { username: 'friends-alice', displayName: 'Alice Adams', creator: true }),
      bob: insertAccount(database, { username: 'friends-bob', displayName: 'Bob Baker', creator: true, role: 'photographer' }),
      charlie: insertAccount(database, { username: 'friends-charlie', displayName: 'Charlie Chen' }),
      dave: insertAccount(database, { username: 'friends-dave', displayName: 'Dave Doe' }),
      erin: insertAccount(database, { username: 'friends-erin', displayName: 'Erin Ellis' }),
      finn: insertAccount(database, { username: 'friends-finn', displayName: 'Finn Frost' }),
      unconfirmed: insertAccount(database, {
        username: 'friends-unconfirmed',
        ageConfirmed: false,
      }),
      unverified: insertAccount(database, {
        username: 'friends-unverified',
        emailVerified: false,
      }),
      suspended: insertAccount(database, {
        username: 'friends-suspended',
        suspended: true,
      }),
      suspensionPeer: insertAccount(database, {
        username: 'friends-suspension-peer',
      }),
      cappedSender: insertAccount(database, { username: 'friends-capped-sender' }),
      cappedTarget: insertAccount(database, { username: 'friends-capped-target' }),
      rateUser: insertAccount(database, { username: 'friends-rate-user' }),
      ipUsers: Array.from({ length: 4 }, (_, index) =>
        insertAccount(database, { username: `friends-ip-${index}` })),
    };

    const routeRefresh = await request(url, '/friends');
    assert.equal(routeRefresh.status, 200, await readText(routeRefresh));
    assert.match(await readText(routeRefresh), /<html/i);

    const unauthenticatedList = await request(url, '/api/friends');
    assert.equal(unauthenticatedList.status, 401);
    const ageUnconfirmedList = await request(url, '/api/friends', {
      cookie: accounts.unconfirmed.cookie,
    });
    assert.equal(ageUnconfirmedList.status, 403);
    const emailUnverifiedList = await request(url, '/api/friends', {
      cookie: accounts.unverified.cookie,
    });
    assert.equal(emailUnverifiedList.status, 403);
    const crossOriginRequest = await sendAccountRequest(
      url,
      accounts.alice.cookie,
      'friends-charlie',
      { origin: null },
    );
    assert.equal(crossOriginRequest.status, 403);

    for (const [pathname, body] of [
      ['/api/friends', undefined],
      ['/api/friends/requests', { username: 'friends-charlie' }],
      [`/api/friends/requests/${accounts.charlie.userId}/accept`, {}],
      [`/api/friends/requests/${accounts.charlie.userId}/decline`, {}],
      [`/api/friends/requests/${accounts.charlie.userId}/cancel`, {}],
      [`/api/friends/${accounts.charlie.userId}/remove`, {}],
    ]) {
      const response = await request(url, pathname, {
        method: body === undefined ? 'GET' : 'POST',
        body,
        cookie: accounts.bob.creatorCookie,
      });
      assert.equal(response.status, 403, `${pathname}: ${await readText(response)}`);
    }

    const selfRequest = await sendAccountRequest(url, accounts.alice.cookie, 'friends-alice');
    assert.equal(selfRequest.status, 200);
    assert.equal((await readJson(selfRequest)).message, genericRequestMessage);
    assert.equal(database.prepare(
      'SELECT COUNT(*) AS count FROM friendships',
    ).get().count, 0);

    const incoming = await sendAccountRequest(
      url,
      accounts.alice.cookie,
      'friends-bob',
    );
    const missing = await sendAccountRequest(
      url,
      accounts.alice.cookie,
      'friends-no-such-user',
    );
    assert.equal(incoming.status, 200);
    assert.equal(missing.status, 200);
    assert.deepEqual(await readJson(incoming), await readJson(missing));
    assert.deepEqual(await readJson(incoming), {
      ok: true,
      message: genericRequestMessage,
    });
    const storedPair = database.prepare(`
      SELECT user_low_id, user_high_id FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.alice.userId, accounts.bob.userId),
      Math.max(accounts.alice.userId, accounts.bob.userId),
    );
    assert.ok(storedPair.user_low_id < storedPair.user_high_id);

    const bobList = await request(url, '/api/friends', { cookie: accounts.bob.cookie });
    assert.equal(bobList.status, 200);
    const bobFriendships = await readJson(bobList);
    assert.equal(bobFriendships.incomingRequests[0].otherUserId, accounts.alice.userId);

    const strangerList = await request(url, `/api/friends?userId=${accounts.bob.userId}`, {
      cookie: accounts.charlie.cookie,
    });
    assert.equal(strangerList.status, 200);
    assert.deepEqual(await readJson(strangerList), {
      friends: [],
      incomingRequests: [],
      outgoingRequests: [],
    });
    const strangerAccept = await request(
      url,
      `/api/friends/requests/${accounts.alice.userId}/accept`,
      { method: 'POST', body: {}, cookie: accounts.charlie.cookie },
    );
    assert.equal(strangerAccept.status, 404);
    assert.equal(database.prepare(
      'SELECT status FROM friendships WHERE requester_id = ?',
    ).get(accounts.alice.userId).status, 'pending');

    const requestBack = await sendAccountRequest(
      url,
      accounts.bob.cookie,
      'friends-alice',
    );
    assert.equal(requestBack.status, 200);
    assert.equal(database.prepare(`
      SELECT status FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.alice.userId, accounts.bob.userId),
      Math.max(accounts.alice.userId, accounts.bob.userId),
    ).status, 'accepted', 'a request sent back accepts the existing request');

    const aliceList = await request(url, '/api/friends', { cookie: accounts.alice.cookie });
    assert.equal(aliceList.status, 200);
    const aliceFriends = await readJson(aliceList);
    assert.equal(aliceFriends.friends.length, 1);
    for (const item of [
      ...aliceFriends.friends,
      ...bobFriendships.incomingRequests,
    ]) {
      assert.deepEqual(Object.keys(item).sort(), [
        'avatarInitials',
        'createdAt',
        'displayName',
        'friendshipId',
        'hasAvatarPhoto',
        'otherUserId',
        'peerId',
        'username',
      ]);
      assert.doesNotMatch(JSON.stringify(item), /email|phone|location|identity|role/i);
    }

    const bobCannotAcceptAnotherUsersRequest = await sendAccountRequest(
      url,
      accounts.dave.cookie,
      'friends-alice',
    );
    assert.equal(bobCannotAcceptAnotherUsersRequest.status, 200);
    const senderAccept = await request(
      url,
      `/api/friends/requests/${accounts.alice.userId}/accept`,
      { method: 'POST', body: {}, cookie: accounts.dave.cookie },
    );
    assert.equal(senderAccept.status, 404);
    assert.equal(database.prepare(`
      SELECT status FROM friendships WHERE requester_id = ? AND user_low_id = ?
    `).get(accounts.dave.userId, Math.min(accounts.alice.userId, accounts.dave.userId)).status, 'pending');
    const receiverAccept = await request(
      url,
      `/api/friends/requests/${accounts.dave.userId}/accept`,
      { method: 'POST', body: {}, cookie: accounts.alice.cookie },
    );
    assert.equal(receiverAccept.status, 200, await readText(receiverAccept));

    const declineRequest = await sendAccountRequest(
      url,
      accounts.charlie.cookie,
      'friends-erin',
    );
    assert.equal(declineRequest.status, 200);
    const declineResponse = await request(
      url,
      `/api/friends/requests/${accounts.charlie.userId}/decline`,
      { method: 'POST', body: {}, cookie: accounts.erin.cookie },
    );
    assert.equal(declineResponse.status, 200);
    const declinedPair = database.prepare(`
      SELECT user_low_id, user_high_id, declined_at
      FROM declined_friend_requests
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.charlie.userId, accounts.erin.userId),
      Math.max(accounts.charlie.userId, accounts.erin.userId),
    );
    assert.ok(declinedPair);
    const requestDuringCooldown = await sendAccountRequest(
      url,
      accounts.charlie.cookie,
      'friends-erin',
    );
    assert.equal(requestDuringCooldown.status, 200);
    assert.equal((await readJson(requestDuringCooldown)).message, genericRequestMessage);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(declinedPair.user_low_id, declinedPair.user_high_id).count, 0);

    database.prepare(`
      UPDATE declined_friend_requests SET declined_at = ?
      WHERE user_low_id = ? AND user_high_id = ?
    `).run(
      Date.now() - friendRequestCooldownMs - 1,
      declinedPair.user_low_id,
      declinedPair.user_high_id,
    );
    const requestAfterCooldown = await sendAccountRequest(
      url,
      accounts.charlie.cookie,
      'friends-erin',
    );
    assert.equal(requestAfterCooldown.status, 200);
    assert.equal((await readJson(requestAfterCooldown)).message, genericRequestMessage);
    assert.equal(database.prepare(`
      SELECT status FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(declinedPair.user_low_id, declinedPair.user_high_id).status, 'pending');
    assert.equal((await request(
      url,
      `/api/friends/requests/${accounts.erin.userId}/cancel`,
      { method: 'POST', body: {}, cookie: accounts.charlie.cookie },
    )).status, 200);

    const cancelRequest = await sendAccountRequest(
      url,
      accounts.charlie.cookie,
      'friends-finn',
    );
    assert.equal(cancelRequest.status, 200);
    const cancelResponse = await request(
      url,
      `/api/friends/requests/${accounts.finn.userId}/cancel`,
      { method: 'POST', body: {}, cookie: accounts.charlie.cookie },
    );
    assert.equal(cancelResponse.status, 200);

    const blockedTargets = await sendAccountRequest(
      url,
      accounts.alice.cookie,
      'friends-unconfirmed',
    );
    assert.equal((await readJson(blockedTargets)).message, genericRequestMessage);
    const suspendedTarget = await sendAccountRequest(
      url,
      accounts.alice.cookie,
      'friends-suspended',
    );
    assert.deepEqual(await readJson(suspendedTarget), await readJson(blockedTargets));
    await sendAccountRequest(
      url,
      accounts.alice.cookie,
      'friends-suspension-peer',
    );
    await sendAccountRequest(
      url,
      accounts.suspensionPeer.cookie,
      'friends-alice',
    );
    database.prepare(`
      INSERT INTO account_suspensions (user_id, reason, suspended_at, ends_at)
      VALUES (?, 'test suspension after friendship', ?, NULL)
    `).run(accounts.suspensionPeer.userId, Date.now());
    const listWithSuspendedFriend = await request(url, '/api/friends', {
      cookie: accounts.alice.cookie,
    });
    assert.equal((await readJson(listWithSuspendedFriend)).friends.some(
      (friend) => friend.otherUserId === accounts.suspensionPeer.userId,
    ), false);

    const blockAliceFromBob = await request(url, '/api/settings/blocks', {
      method: 'POST',
      body: { userId: accounts.bob.userId },
      cookie: accounts.alice.cookie,
    });
    assert.equal(blockAliceFromBob.status, 200, await readText(blockAliceFromBob));
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.alice.userId, accounts.bob.userId),
      Math.max(accounts.alice.userId, accounts.bob.userId),
    ).count, 0, 'blocking deletes the accepted friendship');
    const blockedRequest = await sendAccountRequest(
      url,
      accounts.bob.cookie,
      'friends-alice',
    );
    assert.equal((await readJson(blockedRequest)).message, genericRequestMessage);
    const unblock = await request(
      url,
      `/api/settings/blocks/${accounts.bob.userId}/remove`,
      { method: 'POST', cookie: accounts.alice.cookie },
    );
    assert.equal(unblock.status, 200);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.alice.userId, accounts.bob.userId),
      Math.max(accounts.alice.userId, accounts.bob.userId),
    ).count, 0, 'unblocking does not restore a friendship');

    // Blocking by personal identity id (the Map friend peek flow) ends the
    // friendship and removes the pair from each other's chat immediately.
    const blockChatAlice = insertAccount(database, { username: 'block-chat-alice' });
    const blockChatBob = insertAccount(database, { username: 'block-chat-bob' });
    const blockChatNow = Date.now();
    const [blockChatLow, blockChatHigh] = [
      blockChatAlice.userId,
      blockChatBob.userId,
    ].sort((first, second) => first - second);
    database.prepare(`
      INSERT INTO friendships (
        user_low_id, user_high_id, requester_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, 'accepted', ?, ?)
    `).run(blockChatLow, blockChatHigh, blockChatAlice.userId, blockChatNow, blockChatNow);
    const preBlockMessage = await request(url, '/send-message', {
      method: 'POST',
      cookie: blockChatAlice.cookie,
      body: { toIdentityId: blockChatBob.personalIdentityId, text: 'Before the block' },
    });
    assert.equal(preBlockMessage.status, 201, await readText(preBlockMessage));
    const threadBeforeBlock = await request(
      url,
      `/messages?identityId=${blockChatAlice.personalIdentityId}`,
      { cookie: blockChatBob.cookie },
    );
    assert.equal(threadBeforeBlock.status, 200);

    const blockByIdentity = await request(url, '/api/settings/blocks', {
      method: 'POST',
      body: { identityId: blockChatBob.personalIdentityId },
      cookie: blockChatAlice.cookie,
    });
    assert.equal(blockByIdentity.status, 200, await readText(blockByIdentity));
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM user_blocks
      WHERE blocker_id = ? AND blocked_id = ?
    `).get(blockChatAlice.userId, blockChatBob.userId).count, 1);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(blockChatLow, blockChatHigh).count, 0,
    'blocking by identity ends location sharing between the pair');

    const threadAfterBlock = await request(
      url,
      `/messages?identityId=${blockChatAlice.personalIdentityId}`,
      { cookie: blockChatBob.cookie },
    );
    assert.equal(threadAfterBlock.status, 404);
    const inboxAfterBlock = await request(url, '/messages', {
      cookie: blockChatBob.cookie,
    });
    assert.equal(inboxAfterBlock.status, 200);
    assert.equal((await readJson(inboxAfterBlock)).conversations.some(
      (conversation) => conversation.identityId === blockChatAlice.personalIdentityId,
    ), false);
    const blockedSendFromBob = await request(url, '/send-message', {
      method: 'POST',
      cookie: blockChatBob.cookie,
      body: { toIdentityId: blockChatAlice.personalIdentityId, text: 'After the block' },
    });
    assert.equal(blockedSendFromBob.status, 409);
    const blockedSendFromAlice = await request(url, '/send-message', {
      method: 'POST',
      cookie: blockChatAlice.cookie,
      body: { toIdentityId: blockChatBob.personalIdentityId, text: 'After the block' },
    });
    assert.equal(blockedSendFromAlice.status, 409);

    await sendAccountRequest(url, accounts.erin.cookie, 'friends-finn');
    await sendAccountRequest(url, accounts.finn.cookie, 'friends-erin');
    assert.equal(database.prepare(`
      SELECT status FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.erin.userId, accounts.finn.userId),
      Math.max(accounts.erin.userId, accounts.finn.userId),
    ).status, 'accepted');
    const blockFromFinn = await request(url, '/api/settings/blocks', {
      method: 'POST',
      body: { userId: accounts.erin.userId },
      cookie: accounts.finn.cookie,
    });
    assert.equal(blockFromFinn.status, 200);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE user_low_id = ? AND user_high_id = ?
    `).get(
      Math.min(accounts.erin.userId, accounts.finn.userId),
      Math.max(accounts.erin.userId, accounts.finn.userId),
    ).count, 0, 'a reverse-direction block deletes the relationship too');

    const removePairResponse = await request(
      url,
      `/api/friends/${accounts.alice.userId}/remove`,
      { method: 'POST', body: {}, cookie: accounts.dave.cookie },
    );
    assert.equal(removePairResponse.status, 200);

    insertPendingFriendship(database, accounts.cappedSender.userId, accounts.cappedTarget.userId);
    for (let index = 0; index < 19; index += 1) {
      const other = insertAccount(database, {
        username: `friends-cap-peer-${index}`,
      });
      insertPendingFriendship(database, accounts.cappedSender.userId, other.userId);
    }
    const pendingCapResponse = await sendAccountRequest(
      url,
      accounts.cappedSender.cookie,
      'friends-charlie',
    );
    assert.equal(pendingCapResponse.status, 200);
    assert.equal((await readJson(pendingCapResponse)).message, genericRequestMessage);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE requester_id = ? AND status = 'pending'
    `).get(accounts.cappedSender.userId).count, 20);

    const accountRateResponses = [];
    for (let index = 0; index < 10; index += 1) {
      accountRateResponses.push(await sendAccountRequest(
        url,
        accounts.rateUser.cookie,
        `friends-no-such-user-${index}`,
        { forwardedFor: '198.51.100.1' },
      ));
    }
    assert.ok(accountRateResponses.every((response) => response.status === 200));
    const accountRateLimited = await sendAccountRequest(
      url,
      accounts.rateUser.cookie,
      'friends-no-such-user-10',
      { forwardedFor: '198.51.100.1' },
    );
    assert.equal(accountRateLimited.status, 429);

    // The per-IP cap is generous (100 per 15 minutes): use enough accounts
    // and distinct targets so neither the per-account nor per-target cap
    // fires first.
    const ipAccounts = [...accounts.ipUsers];
    for (let index = 0; index < 7; index += 1) {
      ipAccounts.push(insertAccount(database, {
        username: `friends-ip-extra-${index}`,
      }));
    }
    const ipRateResponses = [];
    for (let index = 0; index < 101; index += 1) {
      const account = ipAccounts[index % ipAccounts.length];
      ipRateResponses.push(await sendAccountRequest(
        url,
        account.cookie,
        `friends-no-such-${index}`,
        { forwardedFor: '198.51.100.2' },
      ));
    }
    assert.equal(ipRateResponses.filter((response) => response.status === 200).length, 100);
    assert.equal(ipRateResponses[100].status, 429);
    assert.ok(ipRateResponses.every((response, index) =>
      index < 100 ? response.status === 200 : response.status === 429));

    const sortedPairCheck = insertAccount(database, { username: 'friends-constraint' });
    insertPendingFriendship(database, accounts.charlie.userId, sortedPairCheck.userId);
    assert.throws(() => database.prepare(`
      INSERT INTO friendships (
        user_low_id, user_high_id, requester_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, 'pending', ?, ?)
    `).run(
      Math.min(accounts.charlie.userId, sortedPairCheck.userId),
      Math.max(accounts.charlie.userId, sortedPairCheck.userId),
      accounts.charlie.userId,
      Date.now(),
      Date.now(),
    ), /UNIQUE constraint failed/);
    assert.throws(() => database.prepare(`
      INSERT INTO friendships (
        user_low_id, user_high_id, requester_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, 'pending', ?, ?)
    `).run(
      sortedPairCheck.userId,
      accounts.charlie.userId,
      accounts.charlie.userId,
      Date.now(),
      Date.now(),
    ), /CHECK constraint failed/);

    const deletionPartner = insertAccount(database, { username: 'friends-delete-partner' });
    const acceptedPartner = insertAccount(database, { username: 'friends-delete-accepted' });
    const deletionAccount = insertAccount(database, { username: 'friends-delete-account' });
    insertPendingFriendship(database, deletionAccount.userId, deletionPartner.userId);
    insertPendingFriendship(database, deletionAccount.userId, acceptedPartner.userId);
    database.prepare(`
      UPDATE friendships SET status = 'accepted'
      WHERE user_low_id = ? AND user_high_id = ?
    `).run(
      Math.min(deletionAccount.userId, acceptedPartner.userId),
      Math.max(deletionAccount.userId, acceptedPartner.userId),
    );
    database.prepare(`
      INSERT INTO declined_friend_requests (user_low_id, user_high_id, declined_at)
      VALUES (?, ?, ?)
    `).run(
      Math.min(deletionAccount.userId, deletionPartner.userId),
      Math.max(deletionAccount.userId, deletionPartner.userId),
      Date.now(),
    );
    database.prepare('DELETE FROM users WHERE id = ?').run(deletionAccount.userId);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM friendships
      WHERE user_low_id = ? OR user_high_id = ?
    `).get(deletionAccount.userId, deletionAccount.userId).count, 0);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM declined_friend_requests
      WHERE user_low_id = ? OR user_high_id = ?
    `).get(deletionAccount.userId, deletionAccount.userId).count, 0);
    assert.deepEqual(database.pragma('foreign_key_check'), []);
  } finally {
    if (database) database.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(uploadsDirectory);
    removeIsolatedTestDirectory(testDirectory);
  }
});
