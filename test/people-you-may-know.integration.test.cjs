'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');
const { readJson, readText } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');
const databaseModule = path.join(root, 'db.js');
const pymkDefaultsMigrationName = 'people_you_may_know_mutual_only_v1';
const cardKeys = ['id', 'identityId', 'mutualFriends', 'name', 'photoUrl', 'username'];

function runDatabaseScript(databasePath, source) {
  return spawnSync(process.execPath, ['-e', source], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
}

function initializeDatabase(databasePath) {
  return runDatabaseScript(
    databasePath,
    `require(${JSON.stringify(databaseModule)}).db.close();`,
  );
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const { port } = listener.address();
      listener.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForServer(url, child, getOutput) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Test server exited during startup.\n${getOutput()}`);
    }
    try {
      const response = await fetch(`${url}/api/session`);
      if (response.status === 401) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Test server did not become ready.\n${getOutput()}`);
}

async function request(url, pathname, {
  method = 'GET',
  body,
  cookie,
  origin = url,
} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function insertAccount(database, {
  username,
  displayName = username,
  role = 'client',
  emailVerified = true,
  hidePymk = true,
  suggestMe = false,
  promptAnswered = true,
  profilePhoto = '',
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot, phone, profile_photo,
      hide_pymk, suggest_me, pymk_prompt_answered
    ) VALUES (?, ?, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', 'test-hash', ?, ?, '', ?, ?, ?, ?)
  `).run(
    username,
    `${username}@example.test`,
    emailVerified ? 1 : 0,
    Date.now(),
    Date.now(),
    Date.now(),
    role,
    displayName,
    profilePhoto,
    hidePymk ? 1 : 0,
    suggestMe ? 1 : 0,
    promptAnswered ? 1 : 0,
  ).lastInsertRowid);
  const identityId = Number(database.prepare(
    `INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'personal')`,
  ).run(userId).lastInsertRowid);
  const sessionId = `${username}-session-${Math.random().toString(16).slice(2)}`;
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, identityId, Date.now() + 60 * 60 * 1000);
  return { userId, identityId, cookie: `gpc_sid=${sessionId}` };
}

function insertDefaultAccount(database, username) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot
    ) VALUES (?, ?, 1, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', 'test-hash', 'client', ?)
  `).run(
    username,
    `${username}@example.test`,
    Date.now(),
    Date.now(),
    Date.now(),
    username,
  ).lastInsertRowid);
  const identityId = Number(database.prepare(
    `INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'personal')`,
  ).run(userId).lastInsertRowid);
  const sessionId = `${username}-session-${Math.random().toString(16).slice(2)}`;
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, identityId, Date.now() + 60 * 60 * 1000);
  return { userId, identityId, cookie: `gpc_sid=${sessionId}` };
}

function addFriendship(database, userId1, userId2, status = 'accepted') {
  const [low, high] = [userId1, userId2].sort((a, b) => a - b);
  database.prepare(`
    INSERT OR IGNORE INTO friendships (
      user_low_id, user_high_id, requester_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(low, high, low, status, Date.now(), Date.now());
}

test('PYMK migration is recorded, backs up before rerun, is idempotent, and defaults new users OFF', () => {
  const testDirectory = createIsolatedTestDirectory('gpc-pymk-migration-');
  const databasePath = path.join(testDirectory, 'pymk-migration.db');

  try {
    const initialized = initializeDatabase(databasePath);
    assert.equal(initialized.status, 0, `${initialized.stderr}\n${initialized.stdout}`);

    const database = new Database(databasePath);
    try {
      // New accounts get privacy-safe defaults without specifying PYMK columns.
      database.prepare(`
        INSERT INTO users (username, email, password_hash, role, spot)
        VALUES ('new-default-user', 'new-default@example.test', 'hash', 'client', 'New User')
      `).run();
      const newUser = database.prepare(`
        SELECT hide_pymk, suggest_me, pymk_prompt_answered
        FROM users WHERE username = 'new-default-user'
      `).get();
      assert.equal(newUser.hide_pymk, 1);
      assert.equal(newUser.suggest_me, 0);
      assert.equal(newUser.pymk_prompt_answered, 0);
      assert.equal(database.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations WHERE name = ?
      `).get(pymkDefaultsMigrationName).count, 1);
      assert.deepEqual(database.pragma('foreign_key_check'), []);
      database.prepare(`
        DELETE FROM schema_migrations WHERE name = ?
      `).run(pymkDefaultsMigrationName);
    } finally {
      database.close();
    }

    const migratedRun = initializeDatabase(databasePath);
    assert.equal(migratedRun.status, 0, `${migratedRun.stderr}\n${migratedRun.stdout}`);
    const migrationOutput = `${migratedRun.stdout}\n${migratedRun.stderr}`;
    const backupPath = migrationOutput.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.ok(backupPath, migrationOutput);
    assert.equal(fs.existsSync(backupPath), true);

    const backup = new Database(backupPath);
    try {
      assert.equal(backup.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations WHERE name = ?
      `).get(pymkDefaultsMigrationName).count, 0);
    } finally {
      backup.close();
    }

    const migrated = new Database(databasePath);
    try {
      const existing = migrated.prepare(`
        SELECT hide_pymk, suggest_me, pymk_prompt_answered
        FROM users WHERE username = 'new-default-user'
      `).get();
      assert.deepEqual(existing, {
        hide_pymk: 1,
        suggest_me: 0,
        pymk_prompt_answered: 0,
      });
      assert.equal(migrated.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations WHERE name = ?
      `).get(pymkDefaultsMigrationName).count, 1);
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }

    const repeated = initializeDatabase(databasePath);
    assert.equal(repeated.status, 0, `${repeated.stderr}\n${repeated.stdout}`);
    assert.doesNotMatch(repeated.stdout, /pre-migration backup/);
  } finally {
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(testDirectory);
  }
});

test('People you may know is off by default, requires opt-in, mutual-only, and no saved-creator signal', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-pymk-db-');
  const databasePath = path.join(databaseDirectory, 'pymk.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-pymk-uploads-');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TRUSTED_PROXY_IPS: '127.0.0.1',
      EMAIL_VERIFICATION_HMAC_KEY: 'pymk-integration-secret-at-least-32-bytes',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  try {
    try {
      await waitForServer(url, child, () => output);
    } catch (error) {
      if (child.exitCode === null && output.includes('TheUniGallery server running on port')) {
        t.skip(`Local HTTP access was unavailable: ${error.message}`);
        return;
      }
      throw new Error(`${error.message}\n${output}`);
    }

    const database = new Database(databasePath);
    database.pragma('foreign_keys = ON');
    try {
      assert.equal(database.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations WHERE name = ?
      `).get(pymkDefaultsMigrationName).count, 1);

      // A newly created account defaults to BOTH PYMK settings OFF.
      const viewer = insertDefaultAccount(database, 'pymk-viewer');
      const defaultsRes = await request(url, '/api/settings', { cookie: viewer.cookie });
      assert.equal(defaultsRes.status, 200);
      const defaults = await readJson(defaultsRes);
      assert.equal(defaults.hidePeopleYouMayKnow, true);
      assert.equal(defaults.suggestMe, false);
      assert.equal(defaults.pymkPromptAnswered, false);
      const hiddenRes = await request(url, '/api/suggestions/people', {
        cookie: viewer.cookie,
      });
      assert.equal(hiddenRes.status, 404);
      assert.deepEqual(await readJson(hiddenRes), { ok: false, error: 'Not found' });

      // Viewer turns the suggestion surface ON (candidates still need their own opt-in).
      const enableRes = await request(url, '/api/settings/people-you-may-know', {
        method: 'POST',
        cookie: viewer.cookie,
        body: { hidePeopleYouMayKnow: false },
      });
      assert.equal(enableRes.status, 200);

      const friends = ['one', 'two', 'three', 'four'].map((suffix) =>
        insertAccount(database, { username: `pymk-friend-${suffix}` }));
      for (const friend of friends) {
        addFriendship(database, viewer.userId, friend.userId);
      }

      // Shares two accepted mutual friends and opted IN: should be shown.
      const goodTwo = insertAccount(database, {
        username: 'pymk-good-two',
        suggestMe: true,
        profilePhoto: 'fake-photo-bytes',
      });
      addFriendship(database, friends[0].userId, goodTwo.userId);
      addFriendship(database, friends[1].userId, goodTwo.userId);

      // Shares three accepted mutual friends and opted IN: should be shown.
      const goodThree = insertAccount(database, {
        username: 'pymk-good-three',
        suggestMe: true,
      });
      addFriendship(database, friends[0].userId, goodThree.userId);
      addFriendship(database, friends[1].userId, goodThree.userId);
      addFriendship(database, friends[2].userId, goodThree.userId);

      // Shares two mutual friends but did NOT opt in (suggest_me = 0): excluded.
      const optOutTarget = insertAccount(database, {
        username: 'pymk-opt-out',
        suggestMe: false,
      });
      addFriendship(database, friends[0].userId, optOutTarget.userId);
      addFriendship(database, friends[1].userId, optOutTarget.userId);

      // Only one accepted mutual friend (even with opt-in): excluded.
      const oneMutual = insertAccount(database, {
        username: 'pymk-one-mutual',
        suggestMe: true,
      });
      addFriendship(database, friends[0].userId, oneMutual.userId);

      // One accepted + one pending friendship is still only one mutual: excluded.
      const pendingMutual = insertAccount(database, {
        username: 'pymk-pending-mutual',
        suggestMe: true,
      });
      addFriendship(database, friends[0].userId, pendingMutual.userId, 'accepted');
      addFriendship(database, friends[1].userId, pendingMutual.userId, 'pending');

      // Saved creator + only one mutual friend: saved-creator signal must not surface them.
      const savedOnly = insertAccount(database, {
        username: 'pymk-saved-creator',
        suggestMe: true,
      });
      addFriendship(database, friends[0].userId, savedOnly.userId);
      const savedCreatorIdentityId = Number(database.prepare(`
        INSERT INTO profile_identities (account_id, identity_type)
        VALUES (?, 'creator')
      `).run(savedOnly.userId).lastInsertRowid);
      database.prepare(`
        INSERT INTO saved_creators (user_id, creator_identity_id, created_at)
        VALUES (?, ?, ?)
      `).run(viewer.userId, savedCreatorIdentityId, Date.now());

      const suggestionsRes = await request(url, '/api/suggestions/people', {
        cookie: viewer.cookie,
      });
      assert.equal(suggestionsRes.status, 200, await readText(suggestionsRes));
      const suggestionsBody = await readJson(suggestionsRes);
      const listed = suggestionsBody.people.map((person) => person.username);
      assert.ok(listed.includes('pymk-good-two'), '2 mutual accepted friends + opt-in should show');
      assert.ok(listed.includes('pymk-good-three'), '3 mutual accepted friends + opt-in should show');
      assert.ok(!listed.includes('pymk-opt-out'), 'candidate without suggest_me opt-in must not show');
      assert.ok(!listed.includes('pymk-one-mutual'), 'only 1 mutual friend must not show');
      assert.ok(!listed.includes('pymk-pending-mutual'), 'pending friendship must not count as mutual');
      assert.ok(!listed.includes('pymk-saved-creator'), 'saved creator signal must not show');
      const goodTwoCard = suggestionsBody.people.find((person) => person.username === 'pymk-good-two');
      assert.deepEqual(Object.keys(goodTwoCard).sort(), [...cardKeys].sort());
      assert.equal(goodTwoCard.mutualFriends, 2);
      assert.equal(goodTwoCard.photoUrl, `/identity/${goodTwo.identityId}/photo`);

      // Candidate opts out: disappears from the list.
      const candidateOptOutRes = await request(url, '/api/settings/people-you-may-know', {
        method: 'POST',
        cookie: goodThree.cookie,
        body: { suggestMe: false },
      });
      assert.equal(candidateOptOutRes.status, 200);
      const afterCandidateOptOutRes = await request(url, '/api/suggestions/people', {
        cookie: viewer.cookie,
      });
      assert.equal(afterCandidateOptOutRes.status, 200);
      const afterCandidateOptOut = await readJson(afterCandidateOptOutRes);
      const afterCandidateOptOutList = afterCandidateOptOut.people.map((p) => p.username);
      assert.ok(afterCandidateOptOutList.includes('pymk-good-two'));
      assert.ok(!afterCandidateOptOutList.includes('pymk-good-three'));

      // Viewer opts out: suggestion endpoint hides behind 404 again.
      const viewerOptOutRes = await request(url, '/api/settings/people-you-may-know', {
        method: 'POST',
        cookie: viewer.cookie,
        body: { hidePeopleYouMayKnow: true },
      });
      assert.equal(viewerOptOutRes.status, 200);
      const afterViewerOptOutRes = await request(url, '/api/suggestions/people', {
        cookie: viewer.cookie,
      });
      assert.equal(afterViewerOptOutRes.status, 404);
      assert.deepEqual(await readJson(afterViewerOptOutRes), { ok: false, error: 'Not found' });
    } finally {
      database.close();
    }
  } finally {
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(databaseDirectory);
    removeIsolatedTestDirectory(uploadsDirectory);
  }
});
