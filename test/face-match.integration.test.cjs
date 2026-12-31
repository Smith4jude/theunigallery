'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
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
  await new Promise((resolve) => listener.close((error) =>
    error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child, getOutput) {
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
  throw new Error(`Test server did not become ready.\n${getOutput()}`);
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

function startFakeGemini(controlPath) {
  const state = { requests: 0 };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      state.requests += 1;
      let control = { faceCount: 1, mode: 'match', matchedFileName: 'photo_1045.jpg' };
      try {
        control = { ...control, ...JSON.parse(fs.readFileSync(controlPath, 'utf8')) };
      } catch {
        // Use defaults.
      }
      const sendText = (status, text) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          candidates: [{
            content: { role: 'model', parts: [{ text }] },
            finishReason: 'STOP',
          }],
        }));
      };
      if (control.mode === 'fail') {
        sendText(500, 'fake failure');
        return;
      }
      let parsed = {};
      try { parsed = JSON.parse(raw); } catch { /* ignore */ }
      const parts = parsed?.contents?.[0]?.parts || [];
      const textAll = parts.map((part) => part.text || '').join('\n');
      if (textAll.includes('Count the faces')) {
        sendText(200, JSON.stringify({ faceCount: control.faceCount }));
        return;
      }
      const filenames = [...textAll.matchAll(/photo_\d+\.jpg/g)].map((m) => m[0]);
      const matches = control.mode === 'empty'
        ? []
        : filenames.filter((name) => name === control.matchedFileName);
      sendText(200, JSON.stringify(matches));
    });
  });
  return { server, state };
}

async function startApp({ faceMatchEnabled, geminiBaseUrl }) {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-face-match-db-');
  const databasePath = path.join(databaseDirectory, 'face-match.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-face-match-uploads-');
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
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'face-match-integration-secret-32-bytes',
      GPC_TEST_LOG_EMAIL_CODES: 'true',
      FACE_MATCH_ENABLED: faceMatchEnabled ? 'true' : '',
      GEMINI_API_KEY: 'face-match-test-key',
      ...(geminiBaseUrl ? { GEMINI_API_BASE_URL: geminiBaseUrl } : {}),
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

function readFaceState(databasePath, username) {
  return withDatabase(databasePath, (database) => database.prepare(`
    SELECT face_id, face_match_opt_in, face_match_consent_at, face_reference_updated_at,
      face_reference_last_changed_at
    FROM users WHERE username = ?
  `).get(username));
}

function backdateFaceReferenceChange(databasePath, username, changedAt) {
  withDatabase(databasePath, (database) => {
    database.prepare(`
      UPDATE users SET face_reference_last_changed_at = ? WHERE username = ?
    `).run(changedAt, username);
  });
}

test('Find My Photos enforces flag, consent, one face, limits, filtering and deletion', async (t) => {
  const geminiDirectory = createIsolatedTestDirectory('gpc-face-gemini-');
  const controlPath = path.join(geminiDirectory, 'control.json');
  fs.writeFileSync(controlPath, JSON.stringify({
    faceCount: 1, mode: 'match', matchedFileName: 'photo_1045.jpg',
  }));
  const fake = startFakeGemini(controlPath);
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  const fakePort = fake.server.address().port;
  const app = await startApp({
    faceMatchEnabled: true,
    geminiBaseUrl: `http://127.0.0.1:${fakePort}`,
  });

  try {
    try {
      await waitForServer(app.url, app.child, app.getOutput);
      // Spec: faceMatch feature active only when env is true AND DB flag is on.
      const _db = new Database(app.databasePath);
      _db.prepare("INSERT INTO feature_flags(name,enabled,updated_at,updated_by) VALUES('faceMatchEnabled',1,?,NULL) ON CONFLICT(name) DO UPDATE SET enabled=1, updated_at=excluded.updated_at").run(Date.now());
      _db.close();
    } catch (error) {
      if (app.child.exitCode === null &&
          app.getOutput().includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw error;
    }

    const selfie = await realImageDataUrl('jpeg');
    const selfieBase64 = selfie.split(',')[1];
    const differentSelfieBuffer = await sharp({
      create: {
        width: 64, height: 64, channels: 3,
        background: { r: 10, g: 20, b: 200 },
      },
    }).jpeg().toBuffer();
    const differentSelfie = `data:image/jpeg;base64,${differentSelfieBuffer.toString('base64')}`;

    const studentCookie = await createVerifiedUser(app, 'facematchstudent', 'student');
    const creatorCookie = await createVerifiedUser(app, 'facematchcreator', 'creator');

    const creatorProfileResponse = await request(app.url, '/api/creator-profile', {
      method: 'POST',
      cookie: creatorCookie,
      body: {
        businessName: 'Face Match Studio',
        category: 'Portrait',
        profilePhoto: selfie,
        gear: [],
        acceptBookings: false,
      },
    });
    const creatorProfileClone = creatorProfileResponse.clone();
    assert.equal(creatorProfileResponse.status, 200, await readText(creatorProfileResponse));
    const creatorProfileJson = await creatorProfileClone.json().catch(() => null);
    const creatorIdentityId = creatorProfileJson?.creator?.id;
    assert.ok(Number.isSafeInteger(creatorIdentityId));

    const allowResponse = await request(app.url, '/device', {
      method: 'POST',
      cookie: creatorCookie,
      body: {
        online: false,
        phone: '0555123456',
        allowGeminiPhotoMatching: true,
      },
    });
    assert.equal(allowResponse.status, 200, await readText(allowResponse));

    const { creatorUserId } = withDatabase(app.databasePath, (database) => ({
      creatorUserId: database.prepare(
        'SELECT id FROM users WHERE username = ?',
      ).get('facematchcreator').id,
    }));
    const jpegBuffer = Buffer.from(selfieBase64, 'base64');
    withDatabase(app.databasePath, (database) => {
      const insert = database.prepare(`
        INSERT INTO creator_photos (file_name, owner_id, identity_id, created_at)
        VALUES (?, ?, ?, ?)
      `);
      for (let n = 1001; n <= 1045; n += 1) {
        const fileName = `photo_${n}.jpg`;
        fs.writeFileSync(path.join(app.uploadsDirectory, fileName), jpegBuffer);
        insert.run(fileName, creatorUserId, creatorIdentityId, Date.now() + n);
      }
    });

    const scan = (cookie, extra = {}) => request(app.url, '/match-photo', {
      method: 'POST',
      cookie,
      body: {
        creatorId: creatorIdentityId,
        consent: true,
        ...extra,
      },
    });

    // (c) signed-in and personal identity are required.
    const unauthenticated = await scan(undefined);
    assert.equal(unauthenticated.status, 401);
    const creatorIdentityScan = await scan(creatorCookie);
    assert.equal(creatorIdentityScan.status, 403);

    // (b) the Settings > Privacy switch must be on first.
    const optOutScan = await scan(studentCookie);
    assert.equal(optOutScan.status, 403);
    assert.match((await readJson(optOutScan)).error || '', /Turn on Find my photos/);
    assert.equal(fake.state.requests, 0);
    // No consent, no save.
    const noConsentSave = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: selfie },
    });
    assert.equal(noConsentSave.status, 403);
    assert.equal(readFaceState(app.databasePath, 'facematchstudent').face_id, '');
    assert.equal(fake.state.requests, 0);

    const consentResponse = await request(app.url, '/api/settings/privacy', {
      method: 'POST',
      cookie: studentCookie,
      body: { faceMatchOptIn: true },
    });
    assert.equal(consentResponse.status, 200, await readText(consentResponse));
    let faceState = readFaceState(app.databasePath, 'facematchstudent');
    assert.ok(Number.isSafeInteger(faceState.face_match_consent_at));
    assert.equal(faceState.face_id, '');

    // (d) exactly one face is required at save time, and a rejected selfie is not stored.
    fs.writeFileSync(controlPath, JSON.stringify({
      faceCount: 2, mode: 'match', matchedFileName: 'photo_1045.jpg',
    }));
    const twoFaces = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: selfie },
    });
    assert.equal(twoFaces.status, 400);
    assert.match((await readJson(twoFaces)).error || '', /exactly one face/);
    assert.equal(readFaceState(app.databasePath, 'facematchstudent').face_id, '');

    // A valid save stores the reference photo; a valid scan uses it.
    fs.writeFileSync(controlPath, JSON.stringify({
      faceCount: 1, mode: 'match', matchedFileName: 'photo_1045.jpg',
    }));
    const saveRes = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: selfie },
    });
    assert.equal(saveRes.status, 200, await readText(saveRes));
    const firstScan = await scan(studentCookie);
    assert.equal(firstScan.status, 200, await readText(firstScan.clone()));
    const firstBody = await readJson(firstScan);
    assert.equal(firstBody.scannedCount, 40);
    assert.deepEqual(firstBody.matches, ['photo_1045.jpg']);
    assert.deepEqual(firstBody.results, [{
      fileName: 'photo_1045.jpg',
      imageUrl: '/uploads/photo_1045.jpg',
      creatorId: creatorIdentityId,
    }]);
    faceState = readFaceState(app.databasePath, 'facematchstudent');
    assert.match(faceState.face_id, /^data:image\/jpeg;base64,/);
    assert.ok(Number.isSafeInteger(faceState.face_reference_updated_at));

    // The same selfie may be reused; a different one cannot replace it yet (save-face enforces 30-day limit).
    assert.equal((await scan(studentCookie)).status, 200);
    const changedSave = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: differentSelfie },
    });
    assert.equal(changedSave.status, 400);
    const changedSaveError = (await readJson(changedSave)).error || '';
    assert.match(changedSaveError, /30 days/);
    assert.match(changedSaveError, /again on/);

    // Consent for an older legal version counts as off: no save, no match,
    // and the stored reference photo is kept but never used while stale.
    withDatabase(app.databasePath, (database) => {
      database.prepare(`
        UPDATE users SET face_match_consent_version = 'outdated-v0'
        WHERE username = 'facematchstudent'
      `).run();
    });
    const staleSettingsResponse = await request(app.url, '/api/settings', {
      cookie: studentCookie,
    });
    assert.equal(staleSettingsResponse.status, 200);
    const staleSettings = await readJson(staleSettingsResponse);
    assert.equal(staleSettings.faceMatchOptIn, false);
    assert.equal(staleSettings.faceMatchConsentStale, true);
    const staleSave = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: selfie },
    });
    assert.equal(staleSave.status, 403);
    assert.match((await readJson(staleSave)).error || '', /current Find my photos consent/);
    const staleScan = await scan(studentCookie);
    assert.equal(staleScan.status, 403);
    assert.match((await readJson(staleScan)).error || '', /agree to the current consent/);
    assert.notEqual(readFaceState(app.databasePath, 'facematchstudent').face_id, '');

    // Re-agreeing stamps the current LEGAL_VERSION and re-enables matching.
    const reConsentResponse = await request(app.url, '/api/settings/privacy', {
      method: 'POST',
      cookie: studentCookie,
      body: { faceMatchOptIn: true },
    });
    assert.equal(reConsentResponse.status, 200, await readText(reConsentResponse));
    const restoredSettings = await readJson(await request(app.url, '/api/settings', {
      cookie: studentCookie,
    }));
    assert.equal(restoredSettings.faceMatchOptIn, true);
    assert.equal(restoredSettings.faceMatchConsentStale, false);
    assert.equal(restoredSettings.faceMatchConsentVersion, 'placeholder-v1');

    // (g) a Gemini failure surfaces an error and no matches.
    fs.writeFileSync(controlPath, JSON.stringify({
      faceCount: 1, mode: 'fail', matchedFileName: 'photo_1045.jpg',
    }));
    const failedScan = await scan(studentCookie);
    assert.equal(failedScan.status, 502);
    assert.equal((await readJson(failedScan)).matches, undefined);

    // (e) five scans per day; the sixth is rejected.
    fs.writeFileSync(controlPath, JSON.stringify({
      faceCount: 1, mode: 'empty', matchedFileName: 'photo_1045.jpg',
    }));
    assert.equal((await scan(studentCookie)).status, 200);
    assert.equal((await scan(studentCookie)).status, 200);
    const sixthScan = await scan(studentCookie);
    assert.equal(sixthScan.status, 429);
    assert.match((await readJson(sixthScan)).error || '', /per day/);

    // (f) each result's photo can be reported.
    const reportResponse = await request(app.url, '/api/reports', {
      method: 'POST',
      cookie: studentCookie,
      body: {
        targetType: 'photo',
        targetId: 'photo_1045.jpg',
        reason: 'harassment',
        note: 'Reported from Find My Photos results.',
      },
    });
    assert.equal(reportResponse.status, 200, await readText(reportResponse));
    const reportCount = withDatabase(app.databasePath, (database) => database.prepare(`
      SELECT COUNT(*) AS count FROM user_reports WHERE target_type = 'photo'
    `).get().count);
    assert.equal(reportCount, 1);

    // (f) creators who turned matching off are excluded.
    const disallowResponse = await request(app.url, '/device', {
      method: 'POST',
      cookie: creatorCookie,
      body: {
        online: false,
        phone: '0555123456',
        allowGeminiPhotoMatching: false,
      },
    });
    assert.equal(disallowResponse.status, 200, await readText(disallowResponse));
    assert.equal((await scan(studentCookie)).status, 403);
    const reallowResponse = await request(app.url, '/device', {
      method: 'POST',
      cookie: creatorCookie,
      body: {
        online: false,
        phone: '0555123456',
        allowGeminiPhotoMatching: true,
      },
    });
    assert.equal(reallowResponse.status, 200, await readText(reallowResponse));

    // (f) blocked and suspended creators are excluded.
    const blockResponse = await request(app.url, '/api/settings/blocks', {
      method: 'POST',
      cookie: studentCookie,
      body: { userId: creatorUserId },
    });
    assert.equal(blockResponse.status, 200, await readText(blockResponse));
    assert.equal((await scan(studentCookie)).status, 409);
    const unblockResponse = await request(
      app.url,
      `/api/settings/blocks/${creatorUserId}/remove`,
      { method: 'POST', cookie: studentCookie, body: {} },
    );
    assert.equal(unblockResponse.status, 200, await readText(unblockResponse));

    withDatabase(app.databasePath, (database) => {
      database.prepare(`
        INSERT INTO account_suspensions (user_id, reason, suspended_at)
        VALUES (?, 'test suspension', ?)
      `).run(creatorUserId, Date.now());
    });
    assert.equal((await scan(studentCookie)).status, 409);
    withDatabase(app.databasePath, (database) => {
      database.prepare('DELETE FROM account_suspensions WHERE user_id = ?')
        .run(creatorUserId);
    });

    // (h) deleting face data removes the reference photo and AI-match results.
    const insertAiResult = () => withDatabase(app.databasePath, (database) => {
      const studentId = database.prepare(
        'SELECT id FROM users WHERE username = ?',
      ).get('facematchstudent').id;
      database.prepare(`
        INSERT INTO messages (
          from_user_id, from_identity_id, sender_name,
          to_user_id, to_identity_id, recipient_name,
          text, image_url, ai_match, created_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1, ?)
      `).run(
        creatorUserId, creatorIdentityId, 'Face Match Studio',
        studentId, 'facematchstudent', 'AI found a match!',
        '/uploads/photo_1045.jpg', Date.now(),
      );
      return studentId;
    });
    const countAiResults = () => withDatabase(app.databasePath, (database) => database.prepare(`
      SELECT COUNT(*) AS count FROM messages WHERE ai_match = 1
    `).get().count);

    insertAiResult();
    assert.equal(countAiResults(), 1);
    const deleteResponse = await request(app.url, '/api/settings/face-data/delete', {
      method: 'POST',
      cookie: studentCookie,
      body: {},
    });
    assert.equal(deleteResponse.status, 200, await readText(deleteResponse));
    faceState = readFaceState(app.databasePath, 'facematchstudent');
    assert.equal(faceState.face_id, '');
    assert.equal(faceState.face_match_opt_in, 0);
    assert.equal(countAiResults(), 0);

    // Simulate 30 days passing so the next save is allowed; the dedicated
    // delete-then-upload checks below prove deletion alone does not reset
    // the window.
    backdateFaceReferenceChange(
      app.databasePath,
      'facematchstudent',
      Date.now() - 31 * 24 * 60 * 60 * 1000,
    );

    // (h) turning the switch off also deletes the reference and results.
    const reConsent = await request(app.url, '/api/settings/privacy', {
      method: 'POST',
      cookie: studentCookie,
      body: { faceMatchOptIn: true },
    });
    assert.equal(reConsent.status, 200, await readText(reConsent));
    const saveFace = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: selfie },
    });
    assert.equal(saveFace.status, 200, await readText(saveFace));
    insertAiResult();
    assert.equal(countAiResults(), 1);
    const optOut = await request(app.url, '/api/settings/privacy', {
      method: 'POST',
      cookie: studentCookie,
      body: { faceMatchOptIn: false },
    });
    assert.equal(optOut.status, 200, await readText(optOut));
    faceState = readFaceState(app.databasePath, 'facematchstudent');
    assert.equal(faceState.face_id, '');
    assert.equal(countAiResults(), 0);

    // (1) deleting face data removes the image but does NOT reset the
    // 30-day replacement window: a different selfie is refused inside it.
    const reConsentAfterDelete = await request(app.url, '/api/settings/privacy', {
      method: 'POST',
      cookie: studentCookie,
      body: { faceMatchOptIn: true },
    });
    assert.equal(reConsentAfterDelete.status, 200, await readText(reConsentAfterDelete));
    const blockedSave = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: differentSelfie },
    });
    assert.equal(blockedSave.status, 400);
    assert.match((await readJson(blockedSave)).error || '', /30 days/);
    assert.equal(readFaceState(app.databasePath, 'facematchstudent').face_id, '');

    // After 30 days the replacement is allowed and re-stamps the window.
    backdateFaceReferenceChange(
      app.databasePath,
      'facematchstudent',
      Date.now() - 31 * 24 * 60 * 60 * 1000,
    );
    const allowedSave = await request(app.url, '/save-face', {
      method: 'POST',
      cookie: studentCookie,
      body: { consent: true, referenceImage: differentSelfie },
    });
    assert.equal(allowedSave.status, 200, await readText(allowedSave));
    faceState = readFaceState(app.databasePath, 'facematchstudent');
    assert.notEqual(faceState.face_id, '');
    assert.ok(faceState.face_reference_last_changed_at > Date.now() - 60_000);

    // (g) image data is never written to the server log output.
    assert.equal(app.getOutput().includes(selfieBase64.slice(0, 96)), false);
    assert.ok(fake.state.requests > 0);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => fake.server.close(resolve));
    removeIsolatedTestDirectory(geminiDirectory);
  }
});

test('Find My Photos route is unavailable while FACE_MATCH_ENABLED is off', async (t) => {
  const app = await startApp({ faceMatchEnabled: false, geminiBaseUrl: null });
  try {
    try {
      await waitForServer(app.url, app.child, app.getOutput);
    } catch (error) {
      if (app.child.exitCode === null &&
          app.getOutput().includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw error;
    }
    const response = await request(app.url, '/match-photo', {
      method: 'POST',
      body: { creatorId: 1, consent: true, referenceImage: 'data:image/jpeg;base64,AAAA' },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await readJson(response), { ok: false, error: 'Not found' });
  } finally {
    await stopApp(app);
  }
});
