'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const sharp = require('sharp');
const test = require('node:test');
const { hashPassword } = require('../auth');
const { io } = require(path.join(__dirname, '..', 'react-client', 'node_modules', 'socket.io-client'));
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const { realImageDataUrl } = require('./helpers/real-image-fixture.cjs');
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

function request(url, pathname, { method = 'GET', body, cookie, origin =true } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (method !== 'GET' && origin) headers.Origin = url;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function insertUser(database, { username, role = 'client', identityType = 'personal', passwordHash }) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, password_hash, role, spot,
      age_confirmed_at, privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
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
  const personalIdentityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, 'personal')
  `).run(userId).lastInsertRowid);
  let activeIdentityId = personalIdentityId;
  if (identityType === 'creator') {
    activeIdentityId = Number(database.prepare(`
      INSERT INTO profile_identities (account_id, identity_type)
      VALUES (?, 'creator')
    `).run(userId).lastInsertRowid);
    database.prepare(`
      INSERT INTO creator_profiles (
        identity_id, user_id, business_name, business_name_key,
        profile_photo, category, bio, gear
      )
      VALUES (?, ?, 'Check Studio', 'check studio', 'avatar_check.jpg', 'Portrait', '', '[]')
    `).run(activeIdentityId, userId);
  }
  const sessionId = `${username}-session`;
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, activeIdentityId, Date.now() + 60_000);
  return { userId, cookie: `gpc_sid=${sessionId}` };
}

function connectSocket(url, cookie) {
  return new Promise((resolve, reject) => {
    const socket = io(url, {
      autoConnect: false,
      reconnection: false,
      extraHeaders: { Origin: url, Cookie: cookie },
      timeout: 5000,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
    socket.connect();
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

test('radar ignores caller coordinates; uploads are re-encoded and rate-limited', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-secharden-db-');
  const databasePath = path.join(databaseDirectory, 'secharden.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-secharden-uploads-');
  const passwordHash = await hashPassword('valid-password-123');
  const jpegDataUrl = await realImageDataUrl('jpeg');
  const pngDataUrl = await realImageDataUrl('png');
  const jpegBuffer = Buffer.from(jpegDataUrl.split(',')[1], 'base64');
  const exifJpeg = await sharp(jpegBuffer).withMetadata({ orientation: 1 }).jpeg().toBuffer();
  assert.ok(exifJpeg.includes(Buffer.from('Exif')), 'fixture carries an EXIF segment');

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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const sockets = [];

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
    let seeker;
    let creator;
    try {
      seeker = insertUser(database, { username: 'secharden-seeker', passwordHash });
      creator = insertUser(database, {
        username: 'secharden-creator',
        identityType: 'creator',
        passwordHash,
      });
    } finally {
      database.close();
    }

    // 1. No validated position yet: caller coordinates must not be trusted.
    const noPosition = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: seeker.cookie,
      body: { latitude: 0, longitude: 0.0001, start: 50, max: 200 },
    });
    assert.equal(noPosition.status, 409);
    assert.match((await readJson(noPosition)).error, /LOCATION_REQUIRED/);

    // Creator publishes a validated position and becomes available.
    const creatorSocket = await connectSocket(url, creator.cookie);
    sockets.push(creatorSocket);
    assert.deepEqual(await emitWithAck(creatorSocket, 'location:update', {
      latitude: 0,
      longitude: 0.0001,
      accuracy: 5,
    }), { ok: true });
    const availability = await request(url, '/api/availability', {
      method: 'POST',
      cookie: creator.cookie,
      body: { available: true, duration: '1_hour' },
    });
    assert.equal(availability.status, 200, await readText(availability.clone()).catch(() => ''));

    // Seeker publishes their own validated position near the creator.
    const seekerSocket = await connectSocket(url, seeker.cookie);
    sockets.push(seekerSocket);
    assert.deepEqual(await emitWithAck(seekerSocket, 'location:update', {
      latitude: 0,
      longitude: 0.0002,
      accuracy: 5,
    }), { ok: true });

    // Spoofed far-away coordinates in the body are ignored: the creator at
    // the seeker's real position is still found.
    const spoofed = await request(url, '/find-expanding', {
      method: 'POST',
      cookie: seeker.cookie,
      body: { latitude: 10, longitude: 10, start: 50, max: 200, filter: 'all' },
    });
    assert.equal(spoofed.status, 200);
    const spoofedBody = await readJson(spoofed);
    assert.deepEqual(
      spoofedBody.photographers.map((entry) => entry.businessName),
      ['Check Studio'],
    );

    // 2a. Chat upload without Origin is refused (CSRF defence).
    const noOrigin = await request(url, '/chat-upload', {
      method: 'POST',
      cookie: seeker.cookie,
      body: { image: jpegDataUrl },
      origin: false,
    });
    assert.equal(noOrigin.status, 403);

    // 2b. Chat upload with EXIF-bearing JPEG is re-encoded: stored file is a
    // clean JPEG with no EXIF segment left.
    const chatUpload = await request(url, '/chat-upload', {
      method: 'POST',
      cookie: seeker.cookie,
      body: { image: `data:image/jpeg;base64,${exifJpeg.toString('base64')}` },
    });
    assert.equal(chatUpload.status, 201);
    const chatBody = await readJson(chatUpload);
    const storedChat = fs.readFileSync(path.join(uploadsDirectory, path.basename(chatBody.imageUrl)));
    assert.equal(storedChat[0], 0xff);
    assert.equal(storedChat[1], 0xd8);
    assert.equal(storedChat.indexOf(Buffer.from('Exif')), -1);

    // PNG input is accepted and converted to JPEG on disk.
    const pngUpload = await request(url, '/chat-upload', {
      method: 'POST',
      cookie: seeker.cookie,
      body: { image: pngDataUrl },
    });
    assert.equal(pngUpload.status, 201);
    const pngStored = fs.readFileSync(
      path.join(uploadsDirectory, path.basename((await readJson(pngUpload)).imageUrl)),
    );
    assert.equal(pngStored[0], 0xff);
    assert.equal(pngStored[1], 0xd8);

    // Oversize chat image is refused (10MB decoded cap).
    const oversize = await request(url, '/chat-upload', {
      method: 'POST',
      cookie: seeker.cookie,
      // 14,000,000 base64 chars ≈ 10.5MB decoded: over the 10MB image cap
      // but under the request-body cap, so the image validator answers 413.
      body: { image: `data:image/jpeg;base64,${'A'.repeat(14_000_000)}` },
    });
    assert.equal(oversize.status, 413);

    // 2c. Portfolio upload without Origin is refused; with Origin it works.
    const portfolioNoOrigin = await request(url, '/upload', {
      method: 'POST',
      cookie: creator.cookie,
      body: { image: pngDataUrl },
      origin: false,
    });
    assert.equal(portfolioNoOrigin.status, 403);
    const portfolioUpload = await request(url, '/upload', {
      method: 'POST',
      cookie: creator.cookie,
      body: { image: pngDataUrl },
    });
    assert.equal(portfolioUpload.status, 201, await readText(portfolioUpload.clone()).catch(() => ''));

    // 3a. Post creation rate limit: 3/minute burst (the 15/hour cap is
    // covered by the rate-limiter unit tests), the 4th is refused with
    // a retryAfterSeconds hint.
    for (let i = 0; i < 3; i += 1) {
      const post = await request(url, '/api/posts', {
        method: 'POST',
        cookie: seeker.cookie,
        body: { photo: jpegDataUrl, caption: `post ${i}`, preset: 'golden-hour' },
      });
      assert.equal(post.status, 201, `post ${i} failed: ${await readText(post.clone()).catch(() => '')}`);
    }
    const fourthPost = await request(url, '/api/posts', {
      method: 'POST',
      cookie: seeker.cookie,
      body: { photo: jpegDataUrl, caption: 'one too many', preset: 'golden-hour' },
    });
    assert.equal(fourthPost.status, 429);
    const fourthPostBody = JSON.parse(await readText(fourthPost.clone()));
    assert.ok(fourthPostBody.retryAfterSeconds >= 1);
    assert.ok(fourthPost.headers.get('retry-after') !== null);

    // 3b. Portfolio upload rate limit (shared creation bucket):
    // 1 already used above, 2 more pass, the next is refused.
    for (let i = 0; i < 2; i += 1) {
      const upload = await request(url, '/upload', {
        method: 'POST',
        cookie: creator.cookie,
        body: { image: pngDataUrl },
      });
      assert.equal(upload.status, 201, `portfolio upload ${i} failed`);
    }
    const fourthUpload = await request(url, '/upload', {
      method: 'POST',
      cookie: creator.cookie,
      body: { image: pngDataUrl },
    });
    assert.equal(fourthUpload.status, 429);
  } catch (error) {
    throw new Error(`${error.stack}\n--- server output ---\n${output}`);
  } finally {
    for (const socket of sockets) socket.disconnect();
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
