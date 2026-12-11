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

test('legal acceptance: registration requires it, legacy accounts re-accept', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-legal-db-');
  const databasePath = path.join(databaseDirectory, 'legal.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-legal-uploads-');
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
      GPC_TEST_LOG_EMAIL_CODES: 'true',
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

    const baseRegistration = {
      username: 'legaluser',
      displayName: 'Legal User',
      email: 'legaluser@example.test',
      password: 'valid-password-123',
      ageConsent: true,
    };

    const rejected = await request(url, '/register', {
      method: 'POST',
      body: baseRegistration,
    });
    assert.equal(rejected.status, 400);
    assert.match((await readJson(rejected)).error, /Terms of Service and Privacy Policy/);

    const outputStart = output.length;
    const accepted = await request(url, '/register', {
      method: 'POST',
      body: { ...baseRegistration, termsAccepted: true },
    });
    assert.equal(accepted.status, 202, await readText(accepted.clone()).catch(() => ''));
    const registrationCookie = accepted.headers.get('set-cookie')?.split(';', 1)[0];
    assert.match(registrationCookie || '', /^gpc_registration=/);

    let code;
    for (let attempt = 0; attempt < 50 && !code; attempt += 1) {
      const newOutput = output.slice(outputStart) || '';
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

    const database = new Database(databasePath);
    try {
      const row = database.prepare(`
        SELECT terms_version, terms_accepted_at, privacy_policy_version
        FROM users WHERE username = 'legaluser'
      `).get();
      assert.equal(row.terms_version, 'placeholder-v1');
      assert.ok(row.terms_accepted_at > 0);
      assert.equal(row.privacy_policy_version, 'placeholder-v1');

      // Legacy account: privacy current, terms never accepted (empty).
      const passwordHash = await hashPassword('valid-password-123');
      const legacyId = Number(database.prepare(`
        INSERT INTO users (
          username, email, email_verified, password_hash, role, spot,
          age_confirmed_at, privacy_policy_accepted_at, privacy_policy_version
        )
        VALUES ('legacy-legal', 'legacy-legal@example.test', 1, ?, 'client', 'legacy-legal', ?, ?, 'placeholder-v1')
      `).run(passwordHash, Date.now(), Date.now()).lastInsertRowid);
      const identityId = Number(database.prepare(`
        INSERT INTO profile_identities (account_id, identity_type)
        VALUES (?, 'personal')
      `).run(legacyId).lastInsertRowid);
      database.prepare(`
        INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
        VALUES ('legacy-legal-session', ?, ?, ?)
      `).run(legacyId, identityId, Date.now() + 60_000);
    } finally {
      database.close();
    }

    const legacyCookie = 'gpc_sid=legacy-legal-session';
    const gated = await request(url, '/api/settings', { cookie: legacyCookie });
    assert.equal(gated.status, 428);
    assert.match((await readJson(gated)).error, /Privacy Policy and Terms of Service/);

    const reaccepted = await request(url, '/api/legal/accept', {
      method: 'POST',
      cookie: legacyCookie,
      body: { accepted: true },
    });
    assert.equal(reaccepted.status, 200, await readText(reaccepted.clone()).catch(() => ''));

    const settings = await request(url, '/api/settings', { cookie: legacyCookie });
    assert.equal(settings.status, 200);

    const check = new Database(databasePath);
    try {
      const row = check.prepare(`
        SELECT terms_version, terms_accepted_at FROM users WHERE username = 'legacy-legal'
      `).get();
      assert.equal(row.terms_version, 'placeholder-v1');
      assert.ok(row.terms_accepted_at > 0);
    } finally {
      check.close();
    }

    // The new user's session is unaffected by the gate.
    assert.equal((await request(url, '/api/settings', { cookie })).status, 200);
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
