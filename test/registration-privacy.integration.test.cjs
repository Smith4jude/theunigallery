'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const { readJson } = require('./helpers/response-body.cjs');
const Database = require('better-sqlite3');
const { hashPassword } = require('../auth');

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

function request(url, pathname, {
  method = 'GET',
  body,
  cookie,
  redirect,
  origin,
} = {}) {
  const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect,
  });
}

function cookieHeaders(response) {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  return (response.headers.get('set-cookie') || '').split(/,(?=\s*[^;,]+=)/);
}

function normalizeCookie(cookie) {
  return cookie.replace(/^gpc_registration=[^;]*/, 'gpc_registration=<token>');
}

test('registration response is equivalent for existing and new emails and creates no session', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(root, `registration-privacy-${process.pid}-${Date.now()}.db`);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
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

    const rolelessPasswordHash = await hashPassword('valid-password-123');
    const database = new Database(databasePath);
    try {
      database.prepare(`
        INSERT INTO users (username, email, email_verified, password_hash, role, spot)
        VALUES (?, ?, 1, ?, 'client', ?)
      `).run('known-account', 'known@example.test', 'stored-password-hash', 'Known account');
      const rolelessUserId = database.prepare(`
        INSERT INTO users (
          username, email, email_verified, password_hash, role, spot,
          privacy_policy_accepted_at, privacy_policy_version,
          terms_accepted_at, terms_version
        )
        VALUES (?, NULL, 0, ?, NULL, ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
      `).run(
        'roleless-account',
        rolelessPasswordHash,
        'Roleless account',
        Date.now(),
        Date.now(),
      ).lastInsertRowid;
      const identityId = database.prepare(`
        INSERT INTO profile_identities (account_id, identity_type)
        VALUES (?, 'personal')
      `).run(rolelessUserId).lastInsertRowid;
      database.prepare(`
        INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
        VALUES (?, ?, ?, ?)
      `).run('roleless-session', rolelessUserId, identityId, Date.now() + 60_000);
    } finally {
      database.close();
    }

    const rolelessHome = await request(url, '/home', {
      cookie: 'gpc_sid=roleless-session',
      redirect: 'manual',
    });
    assert.equal(rolelessHome.status, 302);
    assert.equal(rolelessHome.headers.get('location'), '/confirm-age');

    const legacyLogin = await request(url, '/login', {
      method: 'POST',
      body: { username: 'roleless-account', password: 'valid-password-123' },
    });
    assert.equal(legacyLogin.status, 200);
    assert.equal((await readJson(legacyLogin)).redirect, '/confirm-age');

    const rolelessSession = await request(url, '/api/session', {
      cookie: 'gpc_sid=roleless-session',
    });
    assert.equal((await readJson(rolelessSession)).user.ageConfirmed, false);
    const gatedSettings = await request(url, '/api/settings', {
      cookie: 'gpc_sid=roleless-session',
    });
    assert.equal(gatedSettings.status, 403);
    assert.match((await readJson(gatedSettings)).error, /18 or older/);

    const ageConfirmation = await request(url, '/api/account/age-confirm', {
      method: 'POST',
      body: { confirmed: true },
      cookie: 'gpc_sid=roleless-session',
      origin: url,
    });
    assert.equal(ageConfirmation.status, 200);
    assert.equal((await readJson(ageConfirmation)).redirect, '/home');
    const availableSettings = await request(url, '/api/settings', {
      cookie: 'gpc_sid=roleless-session',
    });
    assert.equal(availableSettings.status, 200);

    const missingPolicyAcknowledgment = await request(url, '/register', {
      method: 'POST',
      body: {
        username: 'missing-policy-user',
        displayName: 'Missing Policy',
        email: 'missing-policy@example.test',
        password: 'valid-password-123',
        ageConsent: true,
      },
    });
    assert.equal(missingPolicyAcknowledgment.status, 400);
    assert.match((await readJson(missingPolicyAcknowledgment)).error, /Privacy Policy/);

    const existingResponse = await request(url, '/register', {
      method: 'POST',
      body: {
        username: 'new-attempt-known-email',
        displayName: 'Known Email',
        email: 'known@example.test',
        password: 'valid-password-123',
        ageConsent: true,
        privacyAccepted: true,
      },
    });
    const newResponse = await request(url, '/register', {
      method: 'POST',
      body: {
        username: 'new-attempt-new-email',
        displayName: 'New Account',
        email: 'new@example.test',
        password: 'valid-password-123',
        ageConsent: true,
        privacyAccepted: true,
      },
    });
    const existingBody = await readJson(existingResponse);
    const newBody = await readJson(newResponse);
    assert.equal(existingResponse.status, 202);
    assert.equal(newResponse.status, existingResponse.status);
    assert.equal(existingResponse.headers.get('content-type'),
      newResponse.headers.get('content-type'));
    assert.equal(existingResponse.headers.get('cache-control'),
      newResponse.headers.get('cache-control'));
    assert.deepEqual(existingBody, newBody);
    assert.deepEqual(cookieHeaders(existingResponse).map(normalizeCookie),
      cookieHeaders(newResponse).map(normalizeCookie));
    assert.match(cookieHeaders(existingResponse)[0], /HttpOnly/i);
    assert.match(cookieHeaders(existingResponse)[0], /SameSite=Lax/i);
    assert.match(cookieHeaders(existingResponse)[0], /Max-Age=86400/i);
    assert.doesNotMatch(cookieHeaders(existingResponse).join(';'), /gpc_sid=/);

    const loginForPending = await request(url, '/login', {
      method: 'POST',
      body: { username: 'new-attempt-new-email', password: 'valid-password-123' },
    });
    const loginForUnknown = await request(url, '/login', {
      method: 'POST',
      body: { username: 'no-such-account', password: 'valid-password-123' },
    });
    assert.equal(loginForPending.status, 401);
    assert.equal(loginForUnknown.status, loginForPending.status);
    assert.deepEqual(await readJson(loginForPending), await readJson(loginForUnknown));

    const resetForKnown = await request(url, '/api/password-reset', {
      method: 'POST',
      body: { email: 'known@example.test' },
    });
    const resetForUnknown = await request(url, '/api/password-reset', {
      method: 'POST',
      body: { email: 'unknown@example.test' },
    });
    assert.equal(resetForKnown.status, 200);
    assert.equal(resetForUnknown.status, resetForKnown.status);
    assert.deepEqual(await readJson(resetForKnown), await readJson(resetForUnknown));

    const verifyState = new Database(databasePath);
    try {
      assert.equal(verifyState.prepare(
        'SELECT COUNT(*) AS count FROM users WHERE email = ?',
      ).get('new@example.test').count, 0);
      assert.equal(verifyState.prepare(`
        SELECT existing_email
        FROM pending_registrations
        WHERE email = ?
      `).get('known@example.test').existing_email, 1);
      assert.equal(verifyState.prepare(`
        SELECT existing_email, code_hash
        FROM pending_registrations
        WHERE email = ?
      `).get('new@example.test').existing_email, 0);
      const pendingIdentity = verifyState.prepare(`
        SELECT spot, privacy_policy_accepted_at, privacy_policy_version
        FROM pending_registrations
        WHERE email = ?
      `).get('new@example.test');
      assert.equal(pendingIdentity.spot, 'New Account');
      assert.equal(Number.isSafeInteger(pendingIdentity.privacy_policy_accepted_at), true);
      assert.equal(pendingIdentity.privacy_policy_version, 'placeholder-v1');
      assert.match(verifyState.prepare(`
        SELECT code_hash FROM pending_registrations WHERE email = ?
      `).get('new@example.test').code_hash, /^hmac-sha256:/);
      assert.deepEqual(verifyState.pragma('foreign_key_check'), []);
    } finally {
      verifyState.close();
    }
    assert.doesNotMatch(output, /known@example\.test|new@example\.test|123456/);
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
  }
});
