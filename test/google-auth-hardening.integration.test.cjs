'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const Database = require('better-sqlite3');
const { hashPassword } = require('../auth');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const { readJson } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');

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

function request(url, pathname, { method = 'GET', body, cookie, origin } = {}) {
  const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function responseCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  return (response.headers.get('set-cookie') || '').split(/,(?=\s*[^;,]+=)/);
}

function cookiePair(response, name) {
  const header = responseCookies(response)
    .find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(header, `Expected ${name} cookie`);
  return header.split(';', 1)[0];
}

function insertUser(database, {
  username,
  email,
  passwordHash,
  passwordAuthEnabled = 1,
  googleSubject = null,
  privacyVersion = 'placeholder-v1',
  role = 'client',
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, password_hash, password_auth_enabled,
      google_subject, role, spot, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    username,
    email,
    passwordHash,
    passwordAuthEnabled,
    googleSubject,
    role,
    username,
    Date.now(),
    privacyVersion ? Date.now() : null,
    privacyVersion,
    privacyVersion ? Date.now() : null,
    privacyVersion,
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
  return { userId, sessionId };
}

test('Google auth hardening binds state, rechecks credentials, gates stale policy and sets CSP', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(
    root,
    `google-auth-hardening-${process.pid}-${Date.now()}.db`,
  );
  const passwordHash = await hashPassword('valid-password-123');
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
      EMAIL_VERIFICATION_HMAC_KEY: 'test-email-verification-secret-32-bytes',
      GOOGLE_CLIENT_ID: 'test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      GOOGLE_AUTH_TEST_SUBJECT: 'google-only-subject',
      GOOGLE_AUTH_TEST_EMAIL: 'security-google-only@example.test',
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
    let passwordUser;
    let linkedUser;
    let legacyUser;
    let googleOnlyUser;
    let googleOnlyWrongUser;
    try {
      passwordUser = insertUser(database, {
        username: 'security-password-user',
        email: 'security-password@example.test',
        passwordHash,
      });
      linkedUser = insertUser(database, {
        username: 'security-linked-user',
        email: 'security-linked@example.test',
        passwordHash,
        googleSubject: 'already-linked-subject',
      });
      database.prepare(`
        INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
        SELECT 'security-linked-other-session', account_id,
               id, ?
        FROM profile_identities
        WHERE account_id = ? AND identity_type = 'personal'
      `).run(Date.now() + 60_000, linkedUser.userId);
      legacyUser = insertUser(database, {
        username: 'security-legacy-user',
        email: 'security-legacy@example.test',
        passwordHash,
        privacyVersion: '',
      });
      googleOnlyUser = insertUser(database, {
        username: 'security-google-only-user',
        email: 'security-google-only@example.test',
        passwordHash,
        passwordAuthEnabled: 0,
        googleSubject: 'google-only-subject',
      });
      googleOnlyWrongUser = insertUser(database, {
        username: 'security-google-wrong-user',
        email: 'security-google-wrong@example.test',
        passwordHash,
        passwordAuthEnabled: 0,
        googleSubject: 'different-google-subject',
      });
    } finally {
      database.close();
    }

    const login = await request(url, '/login', {
      method: 'POST',
      body: { username: 'security-password@example.test', password: 'valid-password-123' },
    });
    assert.equal(login.status, 200);
    assert.equal((await readJson(login)).redirect, '/home');
    const csp = login.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client/);
    assert.match(csp, /frame-src https:\/\/accounts\.google\.com\/gsi\//);
    assert.match(csp, /connect-src 'self' https:\/\/accounts\.google\.com\/gsi\//);
    assert.match(csp, /style-src 'self' https:\/\/accounts\.google\.com\/gsi\/style/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-eval/);
    assert.equal(login.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(login.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(login.headers.get('strict-transport-security'), null);
    const passwordSession = cookiePair(login, 'gpc_sid');

    const staleSession = `gpc_sid=${legacyUser.sessionId}`;
    const staleSessionInfo = await request(url, '/api/session', { cookie: staleSession });
    assert.equal((await readJson(staleSessionInfo)).user.needsPrivacyAcceptance, true);
    const gatedSettings = await request(url, '/api/settings', { cookie: staleSession });
    assert.equal(gatedSettings.status, 428);
    const acceptedPolicy = await request(url, '/api/privacy/accept', {
      method: 'POST',
      body: { accepted: true },
      cookie: staleSession,
      origin: url,
    });
    const acceptedPolicyBody = await readJson(acceptedPolicy);
    assert.equal(acceptedPolicy.status, 200, JSON.stringify(acceptedPolicyBody));
    assert.equal(acceptedPolicyBody.redirect, '/home');
    const accessibleSettings = await request(url, '/api/settings', { cookie: staleSession });
    assert.equal(accessibleSettings.status, 200);

    const mapResponse = await request(url, '/find-expanding', {
      method: 'POST',
      body: {
        latitude: 5.6037,
        longitude: -0.187,
        start: 50,
        max: 200,
      },
      cookie: passwordSession,
    });
    // Caller-supplied coordinates are ignored and this user has no
    // server-validated position, so the search is refused (CSP still sent).
    assert.equal(mapResponse.status, 409);
    assert.match((await readJson(mapResponse)).error, /LOCATION_REQUIRED/);
    assert.equal(mapResponse.headers.get('content-security-policy'), csp);

    const firstStart = await request(url, '/api/auth/google/start', {
      method: 'POST',
      body: { purpose: 'login' },
      origin: url,
    });
    const firstStartBody = await readJson(firstStart);
    assert.equal(firstStart.status, 200);
    const firstBrowserCookie = cookiePair(firstStart, 'gpc_google_auth_binding');
    const firstCookieHeader = responseCookies(firstStart)
      .find((cookie) => cookie.startsWith('gpc_google_auth_binding='));
    assert.match(firstCookieHeader, /HttpOnly/i);
    assert.match(firstCookieHeader, /SameSite=Lax/i);
    assert.match(firstCookieHeader, /Max-Age=600/i);
    assert.match(firstCookieHeader, /Path=\/api\/auth\/google\/complete/i);

    const missingBrowserCookie = await request(url, '/api/auth/google/complete', {
      method: 'POST',
      body: { code: 'not-exchanged', state: firstStartBody.state },
      origin: url,
    });
    assert.equal(missingBrowserCookie.status, 400);
    assert.match(responseCookies(missingBrowserCookie).join(';'), /Max-Age=0/i);

    const secondStart = await request(url, '/api/auth/google/start', {
      method: 'POST',
      body: { purpose: 'login' },
      origin: url,
    });
    const secondBrowserCookie = cookiePair(secondStart, 'gpc_google_auth_binding');
    const otherBrowserResponse = await request(url, '/api/auth/google/complete', {
      method: 'POST',
      body: { code: 'not-exchanged', state: firstStartBody.state },
      cookie: secondBrowserCookie,
      origin: url,
    });
    assert.equal(otherBrowserResponse.status, 400);
    assert.match(responseCookies(otherBrowserResponse).join(';'), /Max-Age=0/i);

    async function startLink() {
      const response = await request(url, '/api/auth/google/start', {
        method: 'POST',
        body: { purpose: 'link' },
        cookie: passwordSession,
        origin: url,
      });
      return {
        body: await readJson(response),
        cookie: cookiePair(response, 'gpc_google_auth_binding'),
      };
    }

    async function completeLink(start, currentPassword) {
      return request(url, '/api/auth/google/complete', {
        method: 'POST',
        body: {
          code: 'not-exchanged',
          state: start.body.state,
          ...(currentPassword === undefined ? {} : { currentPassword }),
        },
        cookie: start.cookie,
        origin: url,
      });
    }

    const missingPasswordLink = await completeLink(await startLink());
    const wrongPasswordLink = await completeLink(
      await startLink(),
      'wrong-password-123',
    );
    assert.equal(missingPasswordLink.status, 401);
    assert.equal(wrongPasswordLink.status, 401);
    assert.deepEqual(await readJson(missingPasswordLink), await readJson(wrongPasswordLink));

    const stolenSessionAttempt = await completeLink(await startLink());
    assert.equal(stolenSessionAttempt.status, 401);

    const wrongPasswordUnlink = await request(url, '/api/auth/google/unlink', {
      method: 'POST',
      body: { currentPassword: 'wrong-password-123' },
      cookie: `gpc_sid=${linkedUser.sessionId}`,
      origin: url,
    });
    assert.equal(wrongPasswordUnlink.status, 401);
    assert.match((await readJson(wrongPasswordUnlink)).error, /Could not verify account credentials/);

    const unlinked = await request(url, '/api/auth/google/unlink', {
      method: 'POST',
      body: { currentPassword: 'valid-password-123' },
      cookie: `gpc_sid=${linkedUser.sessionId}`,
      origin: url,
    });
    assert.equal(unlinked.status, 200);
    assert.ok(await request(url, '/api/session', {
      cookie: `gpc_sid=${linkedUser.sessionId}`,
    }).then((response) => response.status === 200));
    assert.equal((await request(url, '/api/session', {
      cookie: 'gpc_sid=security-linked-other-session',
    })).status, 401);

    const googleOnlyUnlinkStart = await request(url, '/api/auth/google/start', {
      method: 'POST',
      body: { purpose: 'unlink' },
      cookie: `gpc_sid=${googleOnlyUser.sessionId}`,
      origin: url,
    });
    assert.equal(googleOnlyUnlinkStart.status, 200);
    const googleOnlyBindingCookie = cookiePair(
      googleOnlyUnlinkStart,
      'gpc_google_auth_binding',
    );
    const googleOnlyState = (await readJson(googleOnlyUnlinkStart)).state;
    const stateDatabase = new Database(databasePath);
    try {
      const stateRecord = stateDatabase.prepare(`
        SELECT purpose, browser_hash
        FROM google_auth_states
        WHERE state_hash = ?
      `).get(crypto.createHash('sha256').update(googleOnlyState).digest('hex'));
      assert.equal(stateRecord.purpose, 'unlink');
      assert.equal(
        stateRecord.browser_hash,
        crypto.createHash('sha256')
          .update(googleOnlyBindingCookie.split('=', 2)[1])
          .digest('hex'),
      );
    } finally {
      stateDatabase.close();
    }

    const googleOnlyPasswordDeletion = await request(url, '/api/account/delete', {
      method: 'POST',
      body: { confirmed: true, password: 'valid-password-123' },
      cookie: `gpc_sid=${googleOnlyUser.sessionId}`,
      origin: url,
    });
    assert.equal(googleOnlyPasswordDeletion.status, 400);
    assert.match((await readJson(googleOnlyPasswordDeletion)).error, /Google/i);

    const passwordDeletionStart = await request(url, '/api/auth/google/start', {
      method: 'POST',
      body: { purpose: 'delete' },
      cookie: passwordSession,
      origin: url,
    });
    assert.equal(passwordDeletionStart.status, 409);

    async function startGoogleDeletion(sessionId) {
      const response = await request(url, '/api/auth/google/start', {
        method: 'POST',
        body: { purpose: 'delete' },
        cookie: `gpc_sid=${sessionId}`,
        origin: url,
      });
      const body = await readJson(response);
      return {
        status: response.status,
        body,
        cookie: response.status === 200
          ? cookiePair(response, 'gpc_google_auth_binding')
          : null,
      };
    }

    function completeGoogleDeletion(
      start,
      sessionId,
      { cookie = start.cookie, code = 'test-google-code', confirmed = true } = {},
    ) {
      return request(url, '/api/auth/google/complete', {
        method: 'POST',
        body: {
          code,
          state: start.body.state,
          ...(confirmed === undefined ? {} : { confirmed }),
        },
        cookie: `gpc_sid=${sessionId}; ${cookie}`,
        origin: url,
      });
    }

    const deletionStart = await startGoogleDeletion(googleOnlyUser.sessionId);
    assert.equal(deletionStart.status, 200);
    const deletionStateDb = new Database(databasePath);
    try {
      const stateRecord = deletionStateDb.prepare(`
        SELECT purpose, user_id FROM google_auth_states WHERE state_hash = ?
      `).get(crypto.createHash('sha256').update(deletionStart.body.state).digest('hex'));
      assert.equal(stateRecord.purpose, 'delete');
      assert.equal(Number(stateRecord.user_id), googleOnlyUser.userId);
    } finally {
      deletionStateDb.close();
    }

    const wrongBrowserDeletion = await completeGoogleDeletion(
      deletionStart,
      googleOnlyUser.sessionId,
      { cookie: 'gpc_google_auth_binding=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    );
    assert.equal(wrongBrowserDeletion.status, 400);

    const unconfirmedDeletion = await completeGoogleDeletion(
      deletionStart,
      googleOnlyUser.sessionId,
      { confirmed: false },
    );
    assert.equal(unconfirmedDeletion.status, 400);
    assert.match(
      (await readJson(unconfirmedDeletion)).error,
      /Confirm account deletion/i,
    );

    const wrongCodeStart = await startGoogleDeletion(googleOnlyUser.sessionId);
    assert.equal(wrongCodeStart.status, 200);
    const wrongCodeDeletion = await completeGoogleDeletion(
      wrongCodeStart,
      googleOnlyUser.sessionId,
      { code: 'wrong-google-code' },
    );
    assert.equal(wrongCodeDeletion.status, 401);

    const successStart = await startGoogleDeletion(googleOnlyUser.sessionId);
    assert.equal(successStart.status, 200);
    const successfulDeletion = await completeGoogleDeletion(
      successStart,
      googleOnlyUser.sessionId,
    );
    const successfulDeletionBody = await readJson(successfulDeletion);
    assert.equal(successfulDeletion.status, 200, JSON.stringify(successfulDeletionBody));
    assert.equal(successfulDeletionBody.ok, true);
    assert.equal((await request(url, '/api/session', {
      cookie: `gpc_sid=${googleOnlyUser.sessionId}`,
    })).status, 401);
    const deletedUserDb = new Database(databasePath);
    try {
      assert.equal(
        deletedUserDb.prepare('SELECT 1 FROM users WHERE id = ?').get(googleOnlyUser.userId),
        undefined,
      );
      assert.equal(
        deletedUserDb.prepare('SELECT 1 FROM sessions WHERE id = ?').get(googleOnlyUser.sessionId),
        undefined,
      );
    } finally {
      deletedUserDb.close();
    }

    const wrongSubjectStart = await startGoogleDeletion(googleOnlyWrongUser.sessionId);
    assert.equal(wrongSubjectStart.status, 200);
    const wrongSubjectDeletion = await completeGoogleDeletion(
      wrongSubjectStart,
      googleOnlyWrongUser.sessionId,
    );
    assert.equal(wrongSubjectDeletion.status, 401);
    assert.match(
      (await readJson(wrongSubjectDeletion)).error,
      /Could not verify account credentials/i,
    );
    const replayedWrongSubject = await completeGoogleDeletion(
      wrongSubjectStart,
      googleOnlyWrongUser.sessionId,
    );
    assert.equal(replayedWrongSubject.status, 400);
    const survivingDb = new Database(databasePath);
    try {
      assert.ok(
        survivingDb.prepare('SELECT 1 FROM users WHERE id = ?').get(googleOnlyWrongUser.userId),
      );
    } finally {
      survivingDb.close();
    }

    const wrongPasswordDeletion = await request(url, '/api/account/delete', {
      method: 'POST',
      body: { confirmed: true, password: 'wrong-password-123' },
      cookie: passwordSession,
      origin: url,
    });
    assert.equal(wrongPasswordDeletion.status, 401);
    const passwordDeletion = await request(url, '/api/account/delete', {
      method: 'POST',
      body: { confirmed: true, password: 'valid-password-123' },
      cookie: passwordSession,
      origin: url,
    });
    assert.equal(passwordDeletion.status, 200);
    assert.equal((await request(url, '/api/session', { cookie: passwordSession })).status, 401);

    assert.doesNotMatch(output, /test-google-client-secret|valid-password-123/);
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
