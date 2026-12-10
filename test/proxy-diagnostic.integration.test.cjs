'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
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

async function request(url, pathname, {
  method = 'GET',
  body,
  cookie,
  adminToken,
  forwardedFor,
  cfConnectingIp,
} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  if (cfConnectingIp) headers['CF-Connecting-IP'] = cfConnectingIp;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function createUser(url, { username, getOutput }) {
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
  });
  assert.equal(response.status, 202);
  const registrationData = await readJson(response);
  assert.equal(registrationData.redirect, '/verify-email');
  const registrationCookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  assert.match(registrationCookie || '', /^gpc_registration=/);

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
  return sessionCookie.split(';', 1)[0];
}

test('proxy diagnostic requires an admin session and admin token', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-proxy-diagnostic-db-');
  const databasePath = path.join(
    databaseDirectory,
    `proxy-diagnostic-${process.pid}-${Date.now()}.db`,
  );
  const uploadsDirectory = createIsolatedTestDirectory('gpc-proxy-diagnostic-uploads-');
  const adminToken = 'integration-test-admin-token';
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

    const studentCookie = await createUser(url, {
      username: 'diagstudent',
      getOutput: () => output,
    });
    const adminCookie = await createUser(url, {
      username: 'diagadmin',
      getOutput: () => output,
    });

    const database = new Database(databasePath);
    try {
      assert.equal(database.prepare(
        "UPDATE users SET role = 'admin' WHERE username = 'diagadmin'",
      ).run().changes, 1);
    } finally {
      database.close();
    }

    const withoutSession = await request(url, '/admin/proxy-diagnostic');
    assert.equal(withoutSession.status, 401);

    const withStudentCookie = await request(url, '/admin/proxy-diagnostic', {
      cookie: studentCookie,
    });
    assert.equal(withStudentCookie.status, 403);

    const withStudentCookieAndToken = await request(url, '/admin/proxy-diagnostic', {
      cookie: studentCookie,
      adminToken,
    });
    assert.equal(withStudentCookieAndToken.status, 403);

    const withAdminCookieOnly = await request(url, '/admin/proxy-diagnostic', {
      cookie: adminCookie,
    });
    assert.equal(withAdminCookieOnly.status, 401);

    const withAdminCookieWrongToken = await request(url, '/admin/proxy-diagnostic', {
      cookie: adminCookie,
      adminToken: 'wrong-token',
    });
    assert.equal(withAdminCookieWrongToken.status, 403);

    const diagnostic = await request(url, '/admin/proxy-diagnostic', {
      cookie: adminCookie,
      adminToken,
      forwardedFor: '203.0.113.9',
      cfConnectingIp: '198.51.100.7',
    });
    assert.equal(diagnostic.status, 200);
    const data = await readJson(diagnostic);
    assert.deepEqual(
      Object.keys(data).sort(),
      ['cfConnectingIp', 'socketAddress', 'xForwardedFor'],
    );
    assert.equal(data.socketAddress, '127.0.0.1');
    assert.equal(data.xForwardedFor, '203.0.113.9');
    assert.equal(data.cfConnectingIp, '198.51.100.7');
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
