'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const { hashPassword } = require('../auth');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');
const { readJson } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve) => listener.close((error) =>
    error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15_000;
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

function request(url, pathname, { method = 'GET', body, cookie, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (method !== 'GET') headers.Origin = url;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function cookiePair(response, name) {
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : (response.headers.get('set-cookie') || '').split(/,(?=\s*[^;,]+=)/);
  const header = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(header, `Expected ${name} cookie`);
  return header.split(';', 1)[0];
}

function insertUser(database, {
  username,
  email,
  passwordHash,
  passwordAuthEnabled = 1,
  googleSubject = null,
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, password_hash, password_auth_enabled,
      google_subject, role, spot, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (?, ?, 1, ?, ?, ?, 'client', ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
  `).run(
    username,
    email,
    passwordHash,
    passwordAuthEnabled,
    googleSubject,
    username,
    Date.now(),
    Date.now(),
    Date.now(),
  ).lastInsertRowid);
  const identityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, 'personal')
  `).run(userId).lastInsertRowid);
  const sessionId = `${username}-session`;
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, identityId, Date.now() + 60_000);
  return { userId, identityId, sessionId, cookie: `gpc_sid=${sessionId}` };
}

test('account export requires fresh password or Google confirmation and contains only own data', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-export-db-');
  const databasePath = path.join(databaseDirectory, 'export.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-export-uploads-');
  const passwordHash = await hashPassword('valid-password-123');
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
      EMAIL_VERIFICATION_HMAC_KEY: 'integration-email-verification-secret-32-bytes',
      GOOGLE_CLIENT_ID: 'test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      GOOGLE_AUTH_TEST_SUBJECT: 'export-google-subject',
      GOOGLE_AUTH_TEST_EMAIL: 'export-google@example.test',
      GOOGLE_AUTH_TEST_CODE: 'test-google-code',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

    const database = new Database(databasePath);
    let owner;
    let googleUser;
    try {
      owner = insertUser(database, {
        username: 'export-owner',
        email: 'export-owner@example.test',
        passwordHash,
      });
      const friend = insertUser(database, {
        username: 'export-friend',
        email: 'export-friend@example.test',
        passwordHash,
      });
      const blocked = insertUser(database, {
        username: 'export-blocked',
        email: 'export-blocked@example.test',
        passwordHash,
      });
      googleUser = insertUser(database, {
        username: 'export-google-user',
        email: 'export-google@example.test',
        passwordHash,
        passwordAuthEnabled: 0,
        googleSubject: 'export-google-subject',
      });
      const now = Date.now();
      const [lowId, highId] = [owner.userId, friend.userId].sort((a, b) => a - b);
      database.prepare(`
        INSERT INTO friendships (user_low_id, user_high_id, requester_id, status, created_at, updated_at)
        VALUES (?, ?, ?, 'accepted', ?, ?)
      `).run(lowId, highId, owner.userId, now, now);
      database.prepare(`
        INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)
      `).run(owner.userId, blocked.userId, now);
      database.prepare(`
        INSERT INTO messages (from_user_id, from_identity_id, sender_name, to_user_id, to_identity_id, recipient_name, text, created_at)
        VALUES (?, ?, 'export-owner', ?, ?, 'export-friend', 'exported hello', ?)
      `).run(owner.userId, owner.identityId, friend.userId, friend.identityId, now);
      database.prepare(`
        INSERT INTO posts (owner_id, identity_id, identity_type, photo_filename, caption, preset)
        VALUES (?, ?, 'personal', '11111111-1111-4111-8111-111111111111.jpg', 'export post', '')
      `).run(owner.userId, owner.identityId);
      database.prepare(`
        INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details, status)
        VALUES (?, ?, '2027-01-01', '10:00', 'Export booking', 'pending')
      `).run(friend.userId, owner.userId);
    } finally {
      database.close();
    }

    const getExport = await request(url, '/api/account/export', { cookie: owner.cookie });
    assert.notEqual(getExport.status, 200);

    const unauthenticated = await request(url, '/api/account/export', {
      method: 'POST',
      cookie: owner.cookie,
      body: {},
    });
    assert.equal(unauthenticated.status, 401);

    const wrongPassword = await request(url, '/api/account/export', {
      cookie: owner.cookie,
      method: 'POST',
      body: { password: 'wrong-password-123' },
    });
    assert.equal(wrongPassword.status, 401);

    const exported = await request(url, '/api/account/export', {
      cookie: owner.cookie,
      method: 'POST',
      body: { password: 'valid-password-123' },
    });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition') || '', /attachment/);
    const exportText = await exported.text();
    const data = JSON.parse(exportText);
    assert.equal(data.profile.username, 'export-owner');
    assert.equal(data.profile.email, 'export-owner@example.test');
    assert.equal(data.posts.length, 1);
    assert.equal(data.posts[0].caption, 'export post');
    assert.equal(data.bookings.length, 1);
    assert.equal(data.bookings[0].details, 'Export booking');
    assert.deepEqual(data.friends.accepted, ['export-friend']);
    assert.ok(data.friends.accepted.every((entry) => typeof entry === 'string'));
    assert.deepEqual(data.blocks, ['export-blocked']);
    assert.equal(data.messagesSent.length, 1);
    assert.equal(data.messagesSent[0].text, 'exported hello');
    assert.equal(data.consent.passwordLoginEnabled, true);
    assert.equal(data.consent.googleLinked, false);
    assert.ok(data.notificationPreferences);
    assert.doesNotMatch(exportText, /password_hash|passwordHash|google_subject|googleSubject|gpc_sid/);
    assert.ok(!exportText.includes(passwordHash));
    assert.ok(!exportText.includes(owner.sessionId));

    // Google-only account: fresh Google confirmation grants one export.
    const denied = await request(url, '/api/account/export', { method: 'POST', cookie: googleUser.cookie, body: {} });
    assert.equal(denied.status, 401);

    const start = await request(url, '/api/auth/google/start', {
      method: 'POST',
      cookie: googleUser.cookie,
      body: { purpose: 'export' },
    });
    const startBody = await readJson(start);
    assert.equal(start.status, 200, JSON.stringify(startBody));
    assert.ok(startBody?.state, 'expected google start state');
    const bindingCookie = cookiePair(start, 'gpc_google_auth_binding');
    const complete = await request(url, '/api/auth/google/complete', {
      method: 'POST',
      cookie: `${googleUser.cookie}; ${bindingCookie}`,
      body: { code: 'test-google-code', state: startBody.state },
    });
    assert.equal(complete.status, 200);
    assert.equal((await readJson(complete)).exportAuthorized, true);

    const googleExport = await request(url, '/api/account/export', { method: 'POST', cookie: googleUser.cookie, body: {} });
    assert.equal(googleExport.status, 200);
    const googleData = await googleExport.json();
    assert.equal(googleData.profile.username, 'export-google-user');
    assert.equal(googleData.consent.passwordLoginEnabled, false);
    assert.equal(googleData.consent.googleLinked, true);

    // The grant is single-use; the next attempt has no fresh confirmation.
    const afterGrant = await request(url, '/api/account/export', { method: 'POST', cookie: googleUser.cookie, body: {} });
    assert.equal(afterGrant.status, 401);

    // Rate limit: three attempts per day (denied, granted, afterGrant), so
    // the next one is refused before any confirmation check.
    const limited = await request(url, '/api/account/export', { method: 'POST', cookie: googleUser.cookie, body: {} });
    assert.equal(limited.status, 429);
  } finally {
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
