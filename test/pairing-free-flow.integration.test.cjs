'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const sharp = require('sharp');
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
  await new Promise((resolve) => listener.close((error) => resolve()));
  return port;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Test server exited during startup.');
    try { const r = await fetch(`${url}/api/session`); if (r.status === 401) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Test server did not become ready.');
}

async function request(url, pathname, { method = 'GET', body, cookie } = {}) {
  const headers = { Origin: url };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  return fetch(`${url}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function startApp() {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-pairing-db-');
  const databasePath = path.join(databaseDirectory, 'pairing.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-pairing-uploads-');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
      PAYMENTS_ENABLED: 'true',
      DRIVE_ENABLED: 'true',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'pairing-free-flow-secret-32-bytes',
      GPC_TEST_LOG_EMAIL_CODES: 'true',
      GEMINI_API_KEY: 'pairing-test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  return {
    child,
    url,
    databasePath,
    uploadsDirectory,
    databaseDirectory,
    getOutput: () => output,
  };
}

async function stopApp(app) {
  app.child.kill();
  await new Promise((resolve) => {
    if (app.child.exitCode !== null) resolve();
    else app.child.once('exit', resolve);
  });
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${app.databasePath}${suffix}`, { force: true });
  }
  cleanupDatabaseArtifacts(app.databasePath);
  removeIsolatedTestDirectory(app.databaseDirectory);
  removeIsolatedTestDirectory(app.uploadsDirectory);
}

async function createVerifiedUser(app, username, role) {
  const outputStart = app.getOutput().length;
  const response = await request(app.url, '/register', {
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
  assert.equal(response.status, 202, await readText(response));
  const registrationCookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  let code;
  for (let attempt = 0; attempt < 50 && !code; attempt += 1) {
    code = app.getOutput().slice(outputStart)
      .match(/\[TEST\] Email verification code: (\d{6})/)?.[1];
    if (!code) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(code, 'test email provider did not expose the verification code');
  const verifyResponse = await request(app.url, '/api/email-verification/verify', {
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
  const roleResponse = await request(app.url, '/api/role', {
    method: 'POST',
    cookie,
    body: { role },
  });
  assert.equal(roleResponse.status, 200, await readText(roleResponse));
  return cookie;
}

function withDatabase(databasePath, fn) {
  const database = new Database(databasePath);
  try {
    return fn(database);
  } finally {
    database.close();
  }
}

test('full free flow: register, creator setup, booking, pairing, claim, photo fetch', async (t) => {
  const app = await startApp();

  try {
    try {
      await waitForServer(app.url, app.child, app.getOutput);
      // Enable drive flag for unlock testing (free launch: drive off by default).
      withDatabase(app.databasePath, (db) => {
        db.prepare(`UPDATE feature_flags SET enabled = 1 WHERE name = 'driveEnabled'`).run();
      });
    } catch (error) {
      if (app.child.exitCode === null &&
          app.getOutput().includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw error;
    }

    // 1. Register and verify a student and a creator.
    const studentCookie = await createVerifiedUser(app, 'pf-student', 'student');
    const creatorCookie = await createVerifiedUser(app, 'pf-creator', 'creator');

    // 2. Creator setup.
    const selfie = await realImageDataUrl('jpeg');
    const creatorProfileResponse = await request(app.url, '/api/creator-profile', {
      method: 'POST',
      cookie: creatorCookie,
      body: {
        businessName: 'Pairing Studio',
        category: 'Portrait',
        bio: 'Test creator for pairing flow',
        gear: [],
        hourlyRateMinor: 5000,
        acceptBookings: true,
        profilePhoto: selfie,
      },
    });
    assert.equal(creatorProfileResponse.status, 200, await readText(creatorProfileResponse));
    const creatorProfileJson = await readJson(creatorProfileResponse);
    const creatorId = creatorProfileJson.creator.id;
    const creatorIdentityId = creatorProfileJson.creator.identityId;

    // 3. Student requests a booking.
    const bookingResponse = await request(app.url, '/book', {
      method: 'POST',
      cookie: studentCookie,
      body: {
        creatorId,
        date: '2099-01-15',
        time: '10:00',
        details: 'Test booking for pairing flow',
      },
    });
    assert.equal(bookingResponse.status, 201, await readText(bookingResponse));
    const bookingJson = await readJson(bookingResponse);
    const bookingId = bookingJson.booking.id;

    // 4. Creator accepts the booking.
    const acceptResponse = await request(app.url, `/bookings/${bookingId}/respond`, {
      method: 'POST',
      cookie: creatorCookie,
      body: { status: 'accepted' },
    });
    assert.equal(acceptResponse.status, 200, await readText(acceptResponse));

    // 5. Creator generates pairing token.
    const pairingRes = await request(app.url, '/api/settings/pairing/booking', {
      method: 'POST',
      cookie: creatorCookie,
      body: { bookingId },
    });
    assert.equal(pairingRes.status, 200, await readText(pairingRes));
    const pairingBody = await readJson(pairingRes);
    assert.equal(pairingBody.ok, true);
    assert.equal(typeof pairingBody.token, 'string');
    assert.equal(pairingBody.bookingId, bookingId);

    // 6. Student claims the pairing by token.
    const claimRes = await request(app.url, '/api/pair/claim', {
      method: 'POST',
      cookie: studentCookie,
      body: { token: pairingBody.token },
    });
    assert.equal(claimRes.status, 200, await readText(claimRes));
    const claimBody = await readJson(claimRes);
    assert.equal(claimBody.ok, true);
    assert.equal(claimBody.pairingId, pairingBody.pairingId);

    // 7. Student fetches paired photos.
    const photosRes = await request(app.url, `/api/pair/${pairingBody.pairingId}/photos`, {
      method: 'GET',
      cookie: studentCookie,
    });
    assert.equal(photosRes.status, 200, await readText(photosRes));
    const photosBody = await readJson(photosRes);
    assert.equal(photosBody.creator.businessName, 'Pairing Studio');

    // Negative: student not on the booking cannot claim.
    const otherStudentCookie = await createVerifiedUser(app, 'pf-other-student', 'student');
    const rejectClaim = await request(app.url, '/api/pair/claim', {
      method: 'POST',
      cookie: otherStudentCookie,
      body: { token: pairingBody.token },
    });
    assert.equal(rejectClaim.status, 403, await readText(rejectClaim));

    // Negative: reused token (already claimed by same student - idempotent).
    const reusedClaim = await request(app.url, '/api/pair/claim', {
      method: 'POST',
      cookie: studentCookie,
      body: { token: pairingBody.token },
    });
    assert.equal(reusedClaim.status, 200, await readText(reusedClaim));
    const reusedBody = await readJson(reusedClaim);
    assert.equal(reusedBody.alreadyClaimed, true);

    // Negative: guessed pairing id.
    const guessedPhotos = await request(app.url, '/api/pair/999999999/photos', {
      method: 'GET',
      cookie: studentCookie,
    });
    assert.equal(guessedPhotos.status, 404, await readText(guessedPhotos));

    // Negative: revoked token (creator revokes pairing).
    const revokeRes = await request(app.url, '/api/settings/pairing/revoke', {
      method: 'POST',
      cookie: creatorCookie,
      body: { pairingId: pairingBody.pairingId },
    });
    assert.equal(revokeRes.status, 200, await readText(revokeRes));
    const revokedPreview = await request(app.url, `/api/pair/${encodeURIComponent(pairingBody.token)}/preview`, {
      method: 'GET',
      cookie: studentCookie,
    });
    assert.equal(revokedPreview.status, 200, await readText(revokedPreview));
    const revokedBody = await readJson(revokedPreview);
    assert.equal(revokedBody.status, 'revoked');

    // Negative: expired token (create a new pairing and backdate expiry).
    const expiredPairingRes = await request(app.url, '/api/settings/pairing/booking', {
      method: 'POST',
      cookie: creatorCookie,
      body: { bookingId },
    });
    assert.equal(expiredPairingRes.status, 200);
    const expiredBody = await readJson(expiredPairingRes);
    withDatabase(app.databasePath, (db) => {
      db.prepare(`UPDATE pairing_tokens SET expires_at = ? WHERE id = ?`)
        .run(Date.now() - 1000, expiredBody.pairingId);
    });
    const expiredClaim = await request(app.url, '/api/pair/claim', {
      method: 'POST',
      cookie: studentCookie,
      body: { token: expiredBody.token },
    });
    assert.equal(expiredClaim.status, 400, await readText(expiredClaim));

    // Negative: user A cannot unlock user B's photos via /api/unlock/matched-photo.
    const driveRes = await request(app.url, '/api/drive/upload', {
      method: 'POST',
      cookie: creatorCookie,
      body: { dataUrl: selfie },
    });
    assert.equal(driveRes.status, 201, await readText(driveRes));
    const driveBody = await readJson(driveRes);
    const driveItemId = driveBody.id;

    const unlockB = await request(app.url, '/api/unlock/matched-photo', {
      method: 'POST',
      cookie: otherStudentCookie,
      body: { itemId: driveItemId },
    });
    assert.equal(unlockB.status, 404, await readText(unlockB));

    // Negative: user A cannot fetch user B's photos via /uploads/.
    const creatorFilesRes = await request(app.url, '/api/drive', {
      method: 'GET',
      cookie: creatorCookie,
    });
    assert.equal(creatorFilesRes.status, 200);
    const creatorFiles = await readJson(creatorFilesRes);
    if (creatorFiles.items && creatorFiles.items.length > 0) {
      const creatorFileName = creatorFiles.items[0].file_name;
      const stolenFetch = await request(app.url, `/uploads/${creatorFileName}`, {
        method: 'GET',
        cookie: otherStudentCookie,
      });
      assert.equal(stolenFetch.status, 404, await readText(stolenFetch));
    }

  } finally {
    await stopApp(app);
  }
});
