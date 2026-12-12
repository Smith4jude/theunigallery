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
const { realImageDataUrl } = require('./helpers/real-image-fixture.cjs');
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

async function request(url, pathname, { method = 'GET', body, cookie } = {}) {
  const headers = { Origin: url };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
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
  const cookie = sessionCookie.split(';', 1)[0];
  const roleResponse = await request(url, '/api/role', {
    method: 'POST',
    cookie,
    body: { role: 'student' },
  });
  assert.equal(roleResponse.status, 200, await readText(roleResponse));
  return cookie;
}

function readFaceState(databasePath, username) {
  const database = new Database(databasePath);
  try {
    return database.prepare(
      'SELECT face_id, face_match_opt_in FROM users WHERE username = ?',
    ).get(username);
  } finally {
    database.close();
  }
}

test('both face-data deletion routes remove the stored reference image', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-face-delete-db-');
  const databasePath = path.join(databaseDirectory, 'face-delete.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-face-delete-uploads-');
  const referenceImage = await realImageDataUrl('jpeg');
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

    const cookie = await createUser(url, {
      username: 'facedeleteuser',
      getOutput: () => output,
    });

    async function saveReferenceImage() {
      const optIn = await request(url, '/api/settings/privacy', {
        method: 'POST',
        cookie,
        body: { faceMatchOptIn: true },
      });
      assert.equal(optIn.status, 200, await readText(optIn));
      // Deleting face data does not reset the 30-day replacement window;
      // backdate the last-change time to simulate it elapsing (the refusal
      // itself is covered in the face-match integration test).
      const backdateDb = new Database(databasePath);
      try {
        backdateDb.prepare(`
          UPDATE users SET face_reference_last_changed_at = ? WHERE username = ?
        `).run(Date.now() - 31 * 24 * 60 * 60 * 1000, 'facedeleteuser');
      } finally {
        backdateDb.close();
      }
      const saved = await request(url, '/save-face', {
        method: 'POST',
        cookie,
        body: { consent: true, referenceImage },
      });
      assert.equal(saved.status, 200, await readText(saved));
      const state = readFaceState(databasePath, 'facedeleteuser');
      assert.match(state.face_id, /^data:image\/jpeg;base64,/);
      assert.ok(state.face_id.length > 100);
      assert.equal(state.face_match_opt_in, 1);
    }

    await saveReferenceImage();
    const legacyDelete = await request(url, '/remove-face', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(legacyDelete.status, 200, await readText(legacyDelete));
    const afterLegacy = readFaceState(databasePath, 'facedeleteuser');
    assert.equal(afterLegacy.face_id, '');
    assert.equal(afterLegacy.face_match_opt_in, 0);

    await saveReferenceImage();
    const settingsDelete = await request(url, '/api/settings/face-data/delete', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(settingsDelete.status, 200, await readText(settingsDelete));
    const afterSettings = readFaceState(databasePath, 'facedeleteuser');
    assert.equal(afterSettings.face_id, '');
    assert.equal(afterSettings.face_match_opt_in, 0);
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
