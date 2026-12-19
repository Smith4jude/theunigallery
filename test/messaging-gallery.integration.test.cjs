'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const Database = require('better-sqlite3');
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
  await new Promise((resolve, reject) => listener.close((error) =>
    error ? reject(error) : resolve()));
  return port;
}

function startServer(port, databasePath, url, output, uploadsDirectory) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      http_proxy: '',
      https_proxy: '',
      all_proxy: '',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      CORS_ALLOWED_ORIGINS: url,
      NODE_ENV: 'test',
      ADMIN_TOKEN: 'messaging-gallery-test-admin-token',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'messaging-gallery-test-verification-secret-32',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk.toString()));
  child.stderr.on('data', (chunk) => output.push(chunk.toString()));
  return child;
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

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await exited;
}

function createAccount(database, username, role) {
  return Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, verified_at, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot
    )
    VALUES (?, ?, 1, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', 'test-hash', ?, ?)
  `).run(
    username,
    `${username}@example.test`,
    new Date().toISOString(),
    Date.now(),
    Date.now(),
    Date.now(),
    role,
    username,
  ).lastInsertRowid);
}

function createIdentity(database, accountId, type) {
  return Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, ?)
  `).run(accountId, type).lastInsertRowid);
}

test('messages, chat uploads, and creator gallery metadata survive server restart', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(
    __dirname,
    `messaging-gallery-integration-${process.pid}-${Date.now()}.db`,
  );
  const uploadDirectory = createIsolatedTestDirectory('gpc-messaging-gallery-uploads-');
  const output = [];
  const studentSessionId = `persist-student-${crypto.randomUUID()}`;
  const creatorSessionId = `persist-creator-${crypto.randomUUID()}`;
  const creatorPhotoName = `portfolio_${crypto.randomUUID()}.jpg`;
  const chatUploadName = `portfolio_${crypto.randomUUID()}.jpg`;
  const postPhotoName = `${crypto.randomUUID()}.jpg`;
  const creatorPhotoPath = path.join(uploadDirectory, creatorPhotoName);
  const chatUploadPath = path.join(uploadDirectory, chatUploadName);
  const postPhotoPath = path.join(uploadDirectory, 'posts', postPhotoName);
  const jpeg = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAqf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AYf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AYf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/Al//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IT//2gAMAwEAAgADAAAAE//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8BP//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8BP//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8QP//Z',
    'base64',
  );
  let child;
  let database;

  try {
    child = startServer(port, databasePath, url, output, uploadDirectory);
    try {
      await waitForServer(url, child);
    } catch (error) {
      if (child.exitCode === null &&
          output.join('').includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw new Error(`${error.message}\n${output.join('')}`);
    }
    assert.ok(output.join('').includes(`[DB] Database file: ${databasePath}`));

    fs.mkdirSync(uploadDirectory, { recursive: true });
    fs.mkdirSync(path.dirname(postPhotoPath), { recursive: true });
    fs.writeFileSync(creatorPhotoPath, jpeg);
    fs.writeFileSync(chatUploadPath, jpeg);
    fs.writeFileSync(postPhotoPath, jpeg);
    database = new Database(databasePath);
    const studentId = createAccount(database, 'persist-student', 'client');
    const studentIdentityId = createIdentity(database, studentId, 'personal');
    const creatorId = createAccount(database, 'persist-creator', 'photographer');
    createIdentity(database, creatorId, 'personal');
    const creatorIdentityId = createIdentity(database, creatorId, 'creator');
    database.prepare(`
      INSERT INTO creator_profiles (
        identity_id, user_id, business_name, business_name_key, profile_photo,
        category, bio, hourly_rate, accept_bookings, gear
      )
      VALUES (?, ?, 'Persistent Studio', 'persistent studio', ?, 'Portrait', '', NULL, 0, '[]')
    `).run(
      creatorIdentityId,
      creatorId,
      `data:image/jpeg;base64,${jpeg.toString('base64')}`,
    );
    database.prepare(`
      INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
      VALUES (?, ?, ?, ?), (?, ?, ?, ?)
    `).run(
      studentSessionId,
      studentId,
      studentIdentityId,
      Date.now() + 60 * 60 * 1000,
      creatorSessionId,
      creatorId,
      creatorIdentityId,
      Date.now() + 60 * 60 * 1000,
    );
    database.prepare(`
      INSERT INTO creator_photos (file_name, owner_id, identity_id, created_at)
      VALUES (?, ?, ?, ?)
    `).run(creatorPhotoName, creatorId, creatorIdentityId, Date.now());
    const postId = Number(database.prepare(`
      INSERT INTO posts (owner_id, identity_id, identity_type, photo_filename, caption)
      VALUES (?, ?, 'creator', ?, 'Post photo')
    `).run(creatorId, creatorIdentityId, postPhotoName).lastInsertRowid);
    database.prepare(`
      INSERT INTO chat_uploads (file_name, owner_id, created_at)
      VALUES (?, ?, ?)
    `).run(chatUploadName, studentId, Date.now());
    database.close();
    database = null;

    const sendResponse = await fetch(`${url}/send-message`, {
      method: 'POST',
      headers: {
        Cookie: `gpc_sid=${studentSessionId}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        toIdentityId: creatorIdentityId,
        text: 'Persistent message',
        imageUrl: `/uploads/${chatUploadName}`,
      }),
    });
    const sendResponseText = await readText(sendResponse);
    assert.equal(sendResponse.status, 201, sendResponseText);
    const sentMessage = (await readJson(sendResponse)).message;
    assert.ok(sentMessage.id);
    assert.equal(sentMessage.sender.username, 'persist-student');
    database = new Database(databasePath);
    database.prepare('UPDATE users SET spot = ? WHERE id = ?')
      .run('Current Student Name', studentId);
    database.prepare(`
      UPDATE creator_profiles
      SET business_name = ?, business_name_key = ?
      WHERE user_id = ?
    `).run('Current Studio Name', 'current studio name', creatorId);
    database.close();
    database = null;
    await stopServer(child);
    const restartedOutputStart = output.join('').length;
    child = startServer(port, databasePath, url, output, uploadDirectory);
    await waitForServer(url, child);
    assert.ok(
      output.join('').slice(restartedOutputStart)
        .includes(`[DB] Database file: ${databasePath}`),
    );

    const messagesResponse = await fetch(
      `${url}/messages?photographerId=${creatorIdentityId}`,
      { headers: { Cookie: `gpc_sid=${studentSessionId}` } },
    );
    assert.equal(messagesResponse.status, 200);
    const conversation = (await readJson(messagesResponse)).messages;
    assert.equal(conversation.length, 1);
    assert.equal(conversation[0].text, 'Persistent message');
    assert.equal(conversation[0].imageUrl, `/uploads/${chatUploadName}`);
    assert.equal(conversation[0].sender.name, 'Current Student Name');
    assert.equal(conversation[0].sender.username, 'persist-student');
    assert.equal(conversation[0].recipient.businessName, 'Current Studio Name');
    assert.equal(conversation[0].recipient.username, 'persist-creator');

    const feedResponse = await fetch(`${url}/api/feed?role=creator`, {
      headers: { Cookie: `gpc_sid=${studentSessionId}` },
    });
    assert.equal(feedResponse.status, 200);
    const feedItems = (await readJson(feedResponse)).items;
    assert.equal(feedItems[0].identity.businessName, 'Current Studio Name');
    assert.equal(feedItems[0].identity.username, 'persist-creator');

    const galleryResponse = await fetch(`${url}/photos`, {
      headers: { Cookie: `gpc_sid=${studentSessionId}` },
    });
    assert.equal(galleryResponse.status, 200);
    const gallery = (await readJson(galleryResponse)).photos;
    assert.equal(gallery.length, 1);
    assert.equal(gallery[0].fileName, creatorPhotoName);
    assert.equal(gallery[0].creatorId, creatorIdentityId);
    assert.equal(gallery[0].time > 0, true);

    const attachmentResponse = await fetch(`${url}/uploads/${chatUploadName}`, {
      headers: { Cookie: `gpc_sid=${studentSessionId}` },
    });
    if (attachmentResponse.status !== 200) {
      const errorBody = await attachmentResponse.text();
      throw new Error(`Attachment upload failed with status ${attachmentResponse.status}: ${errorBody}`);
    }
    assert.equal(
      Buffer.from(await attachmentResponse.arrayBuffer()).toString('base64'),
      jpeg.toString('base64'),
    );

    const timedAvailabilityResponse = await fetch(`${url}/api/availability`, {
      method: 'POST',
      headers: {
        Cookie: `gpc_sid=${creatorSessionId}`,
        Origin: url,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ available: true, duration: '1_hour' }),
    });
    assert.equal(timedAvailabilityResponse.status, 200, await readText(timedAvailabilityResponse));

    const availabilityResponse = await fetch(`${url}/device`, {
      method: 'POST',
      headers: {
        Cookie: `gpc_sid=${creatorSessionId}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ online: true, lat: 5.6037, lng: -0.187 }),
    });
    assert.equal(availabilityResponse.status, 200, await readText(availabilityResponse));

    async function setBlock(blockerId, blockedId, blocked) {
      database = new Database(databasePath);
      try {
        if (blocked) {
          database.prepare(`
            INSERT INTO user_blocks (blocker_id, blocked_id, created_at)
            VALUES (?, ?, ?)
          `).run(blockerId, blockedId, Date.now());
        } else {
          database.prepare(`
            DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?
          `).run(blockerId, blockedId);
        }
      } finally {
        database.close();
        database = null;
      }
    }

    async function assertBlockedAccess(expectedVisible) {
      const expectedPhotoStatus = expectedVisible ? 200 : 404;
      const studentCookie = `gpc_sid=${studentSessionId}`;
      const creatorCookie = `gpc_sid=${creatorSessionId}`;
      const studentMessages = await fetch(`${url}/messages`, {
        headers: { Cookie: studentCookie },
      });
      assert.equal(studentMessages.status, 200);
      assert.equal(
        (await readJson(studentMessages)).conversations.length,
        expectedVisible ? 1 : 0,
      );
      const creatorMessages = await fetch(`${url}/messages`, {
        headers: { Cookie: creatorCookie },
      });
      assert.equal(creatorMessages.status, 200);
      assert.equal(
        (await readJson(creatorMessages)).messages.length,
        expectedVisible ? 1 : 0,
      );

      const conversation = await fetch(
        `${url}/messages?photographerId=${creatorIdentityId}`,
        { headers: { Cookie: studentCookie } },
      );
      assert.equal(conversation.status, 200);
      assert.equal(
        (await readJson(conversation)).messages.length,
        expectedVisible ? 1 : 0,
      );

      for (const pathname of [
        `/photographer/${creatorIdentityId}/profile`,
        `/photographer/${creatorIdentityId}`,
        `/photographer/${creatorIdentityId}/photo`,
        `/uploads/${creatorPhotoName}`,
        `/uploads/${chatUploadName}`,
        `/api/posts/${postId}/photo`,
      ]) {
        const response = await fetch(`${url}${pathname}`, {
          headers: { Cookie: studentCookie },
        });
        assert.equal(response.status, expectedPhotoStatus, pathname);
      }

      const photos = await fetch(`${url}/photos`, {
        headers: { Cookie: studentCookie },
      });
      assert.equal(photos.status, 200);
      assert.equal((await readJson(photos)).photos.length, expectedVisible ? 1 : 0);

      const activeCreators = await fetch(`${url}/active-photographers`, {
        headers: { Cookie: studentCookie },
      });
      assert.equal(activeCreators.status, 200);
      assert.equal((await readJson(activeCreators)).length, expectedVisible ? 1 : 0);
    }

    await assertBlockedAccess(true);
    await setBlock(creatorId, studentId, true);
    await assertBlockedAccess(false);
    await setBlock(creatorId, studentId, false);
    await assertBlockedAccess(true);
    await setBlock(studentId, creatorId, true);
    await assertBlockedAccess(false);
    await setBlock(studentId, creatorId, false);
    await assertBlockedAccess(true);
  } finally {
    if (database) database.close();
    await stopServer(child);
    for (const file of [creatorPhotoPath, chatUploadPath, postPhotoPath]) {
      fs.rmSync(file, { force: true });
    }
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
    for (const backup of fs.readdirSync(__dirname)
      .filter((name) => name.startsWith(path.basename(databasePath)) && name.endsWith('.bak'))) {
      fs.rmSync(path.join(__dirname, backup), { force: true });
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(uploadDirectory);
  }
});
