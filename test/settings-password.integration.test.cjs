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

function request(url, pathname, { method = 'GET', body, cookie } = {}) {
  const headers = {};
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

test('a stolen session cannot set a password; fresh Google confirmation can', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-setpw-db-');
  const databasePath = path.join(databaseDirectory, 'setpw.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-setpw-uploads-');
  const randomHash = await hashPassword('random-unknown-password-999');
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
      GOOGLE_AUTH_TEST_SUBJECT: 'setpw-subject',
      GOOGLE_AUTH_TEST_EMAIL: 'setpw@example.test',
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
    let userId;
    let identityId;
    try {
      userId = Number(database.prepare(`
        INSERT INTO users (
          username, email, email_verified, password_hash, password_auth_enabled,
          google_subject, role, spot, age_confirmed_at,
          privacy_policy_accepted_at, privacy_policy_version,
          terms_accepted_at, terms_version
        )
        VALUES ('setpw-user', 'setpw@example.test', 1, ?, 0, 'setpw-subject', 'client', 'setpw-user', ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
      `).run(randomHash, Date.now(), Date.now(), Date.now()).lastInsertRowid);
      identityId = Number(database.prepare(`
        INSERT INTO profile_identities (account_id, identity_type)
        VALUES (?, 'personal')
      `).run(userId).lastInsertRowid);
      database.prepare(`
        INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
        VALUES ('setpw-session-main', ?, ?, ?), ('setpw-session-other', ?, ?, ?)
      `).run(userId, identityId, Date.now() + 60_000, userId, identityId, Date.now() + 60_000);
    } finally {
      database.close();
    }
    const cookie = 'gpc_sid=setpw-session-main';

    function readUser() {
      const check = new Database(databasePath);
      try {
        return check.prepare(`
          SELECT password_hash, password_auth_enabled FROM users WHERE id = ?
        `).get(userId);
      } finally {
        check.close();
      }
    }

    // Stolen session alone: the ordinary change-password route needs the
    // current password, which a Google-only account does not have usable.
    const stolenAttempt = await request(url, '/api/settings/password', {
      method: 'POST',
      cookie,
      body: { currentPassword: 'stolen-guess-123', newPassword: 'stolen-pass-123' },
    });
    assert.equal(stolenAttempt.status, 401);
    assert.equal(readUser().password_auth_enabled, 0);
    assert.equal(readUser().password_hash, randomHash);

    // Google confirmation without a browser-bound state proves nothing.
    const stateless = await request(url, '/api/auth/google/complete', {
      method: 'POST',
      cookie,
      body: { code: 'test-google-code', state: 'A'.repeat(43), newPassword: 'stolen-pass-123' },
    });
    assert.equal(stateless.status, 400);
    assert.equal(readUser().password_auth_enabled, 0);

    async function startSetPassword() {
      const response = await request(url, '/api/auth/google/start', {
        method: 'POST',
        cookie,
        body: { purpose: 'set-password' },
      });
      const body = await readJson(response);
      return {
        status: response.status,
        body,
        binding: response.status === 200
          ? cookiePair(response, 'gpc_google_auth_binding')
          : null,
      };
    }

    const wrongBrowserStart = await startSetPassword();
    assert.equal(wrongBrowserStart.status, 200);
    const wrongBrowser = await request(url, '/api/auth/google/complete', {
      method: 'POST',
      cookie: `${cookie}; gpc_google_auth_binding=${'A'.repeat(43)}`,
      body: {
        code: 'test-google-code',
        state: wrongBrowserStart.body.state,
        newPassword: 'stolen-pass-123',
      },
    });
    assert.equal(wrongBrowser.status, 400);
    assert.equal(readUser().password_auth_enabled, 0);

    const goodStart = await startSetPassword();
    assert.equal(goodStart.status, 200);
    const completed = await request(url, '/api/auth/google/complete', {
      method: 'POST',
      cookie: `${cookie}; ${goodStart.binding}`,
      body: {
        code: 'test-google-code',
        state: goodStart.body.state,
        newPassword: 'new-password-123',
      },
    });
    assert.equal(completed.status, 200, await readText(completed.clone()).catch(() => ''));
    const completedBody = await readJson(completed);
    assert.equal(completedBody.passwordLoginEnabled, true);

    const after = readUser();
    assert.equal(after.password_auth_enabled, 1);
    assert.notEqual(after.password_hash, randomHash);

    // Other sessions ended; the current one still works.
    const sessionCheck = new Database(databasePath);
    try {
      const sessions = sessionCheck.prepare(
        'SELECT id FROM sessions WHERE user_id = ?',
      ).all(userId).map((row) => row.id);
      assert.deepEqual(sessions, ['setpw-session-main']);
    } finally {
      sessionCheck.close();
    }
    assert.equal((await request(url, '/api/session', { cookie })).status, 200);
    assert.equal(
      (await request(url, '/api/session', { cookie: 'gpc_sid=setpw-session-other' })).status,
      401,
    );

    // The new password logs in, and set-password cannot run twice.
    const login = await request(url, '/login', {
      method: 'POST',
      body: { username: 'setpw@example.test', password: 'new-password-123' },
    });
    assert.equal(login.status, 200);
    const again = await startSetPassword();
    assert.equal(again.status, 409);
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
