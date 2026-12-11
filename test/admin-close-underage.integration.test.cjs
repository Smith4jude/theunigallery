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
const { readJson, readText } = require('./helpers/response-body.cjs');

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

function request(url, pathname, { method = 'GET', body, cookie, adminToken } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  if (method !== 'GET') headers.Origin = url;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function insertUser(database, { username, role = 'client', passwordHash }) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, password_hash, password_auth_enabled,
      role, spot, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (?, ?, 1, ?, 1, ?, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
  `).run(
    username,
    `${username}@example.test`,
    passwordHash,
    role,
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
  return { userId, identityId, cookie: `gpc_sid=${sessionId}` };
}

test('admin can close an under-18 account with an audited, PII-free entry', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-close-underage-db-');
  const databasePath = path.join(databaseDirectory, 'close-underage.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-close-underage-uploads-');
  const adminToken = 'test-admin-token-close-underage';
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
      ADMIN_TOKEN: adminToken,
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'integration-email-verification-secret-32-bytes',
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
    let admin;
    let target;
    let bookedTarget;
    let reporter;
    try {
      admin = insertUser(database, { username: 'close-admin', role: 'admin', passwordHash });
      reporter = insertUser(database, { username: 'close-reporter', passwordHash });
      target = insertUser(database, { username: 'close-target', passwordHash });
      bookedTarget = insertUser(database, { username: 'close-booked', passwordHash });
      const now = Date.now();
      database.prepare(`
        INSERT INTO user_reports (
          reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, note, snapshot_json, created_at
        )
        VALUES (?, 'close-reporter', 'profile', ?, ?, 'close-target', 'other', 'reported', ?, ?)
      `).run(reporter.userId, String(target.identityId), target.userId, JSON.stringify({ type: 'creator profile', bio: 'snapshot-kept' }), now);
      const tomorrow = new Date(now + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      database.prepare(`
        INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details, status, created_at)
        VALUES (?, ?, ?, '23:59', 'Future booking', 'accepted', ?)
      `).run(reporter.userId, bookedTarget.userId, tomorrow, new Date(now).toISOString());
    } finally {
      database.close();
    }

    const closePath = `/admin/users/${target.userId}/close-underage`;
    const noToken = await request(url, closePath, {
      method: 'POST',
      cookie: admin.cookie,
      body: { confirmed: true },
    });
    assert.equal(noToken.status, 401);

    const wrongToken = await request(url, closePath, {
      method: 'POST',
      cookie: admin.cookie,
      adminToken: 'wrong-token',
      body: { confirmed: true },
    });
    assert.equal(wrongToken.status, 403);

    const nonAdmin = await request(url, closePath, {
      method: 'POST',
      cookie: reporter.cookie,
      adminToken,
      body: { confirmed: true },
    });
    assert.equal(nonAdmin.status, 403);

    const unconfirmed = await request(url, closePath, {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: {},
    });
    assert.equal(unconfirmed.status, 400);

    const bookedClose = await request(url, `/admin/users/${bookedTarget.userId}/close-underage`, {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: { confirmed: true },
    });
    assert.equal(bookedClose.status, 409);

    const closed = await request(url, closePath, {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: { confirmed: true },
    });
    assert.equal(closed.status, 200, await readText(closed.clone()).catch(() => ''));
    assert.equal((await readJson(closed)).ok, true);

    const check = new Database(databasePath);
    try {
      assert.equal(
        check.prepare('SELECT id FROM users WHERE id = ?').get(target.userId),
        undefined,
      );
      assert.equal(
        check.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(target.userId).c,
        0,
      );
      assert.ok(
        check.prepare('SELECT id FROM users WHERE id = ?').get(bookedTarget.userId),
        'account with a future accepted booking is not closed',
      );
      const report = check.prepare(`
        SELECT snapshot_json FROM user_reports WHERE target_user_id = ?
      `).get(target.userId);
      assert.ok(report, 'report evidence snapshot is retained');
      assert.match(report.snapshot_json, /snapshot-kept/);
      const audit = check.prepare(`
        SELECT * FROM moderation_audit_log WHERE action = 'account.close_underage'
      `).get();
      assert.ok(audit);
      assert.equal(audit.admin_id, admin.userId);
      assert.equal(audit.target_id, String(target.userId));
      const auditText = JSON.stringify(audit);
      assert.doesNotMatch(auditText, /close-target/);
      assert.doesNotMatch(auditText, /close-target@example\.test/);
    } finally {
      check.close();
    }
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
