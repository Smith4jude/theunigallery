'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const Database = require('better-sqlite3');
const { hashPassword, newSessionId } = require('../auth');
const { realImageDataUrl } = require('./helpers/real-image-fixture.cjs');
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
  await new Promise((resolve, reject) =>
    listener.close((error) => error ? reject(error) : resolve()));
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

async function request(url, pathname, {
  method = 'GET',
  body,
  cookie,
  origin = url,
} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function insertAccount(database, {
  username,
  role,
  spot,
  passwordHash,
  creator = false,
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot, phone
    ) VALUES (?, ?, 1, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', ?, ?, ?, '')
  `).run(
    username,
    `${username}@example.test`,
    Date.now(),
    Date.now(),
    Date.now(),
    passwordHash,
    role,
    spot,
  ).lastInsertRowid);
  const personalIdentityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, 'personal')
  `).run(userId).lastInsertRowid);
  let creatorIdentityId = null;
  if (creator) {
    creatorIdentityId = Number(database.prepare(`
      INSERT INTO profile_identities (account_id, identity_type)
      VALUES (?, 'creator')
    `).run(userId).lastInsertRowid);
    database.prepare(`
      INSERT INTO creator_profiles (
        identity_id, user_id, business_name, business_name_key, profile_photo,
        category, bio, hourly_rate, accept_bookings, gear
      ) VALUES (?, ?, ?, ?, '', 'Portrait', '', 10000, 1, '[]')
    `).run(creatorIdentityId, userId, `${spot} Studio`, `${username} studio`);
  }
  const sessionId = newSessionId();
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, personalIdentityId, Date.now() + 60 * 60 * 1000);
  return {
    userId,
    personalIdentityId,
    creatorIdentityId,
    cookie: `gpc_sid=${sessionId}`,
  };
}

test('Settings endpoints enforce preferences, blocks, privacy, and account deletion', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(
    root,
    `settings-stage-a-api-${process.pid}-${Date.now()}.db`,
  );
  const uploadsDirectory = createIsolatedTestDirectory('gpc-settings-stage-a-uploads-');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      NODE_ENV: 'development',
      EMAIL_PROVIDER: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'settings-integration-secret-at-least-32-bytes',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  let database;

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

    database = new Database(databasePath);
    const passwordHash = await hashPassword('valid-password-123');
    const student = insertAccount(database, {
      username: 'settings-api-student',
      role: 'client',
      spot: 'Student One',
      passwordHash,
    });
    const creator = insertAccount(database, {
      username: 'settings-api-creator',
      role: 'photographer',
      spot: 'Creator One',
      passwordHash,
      creator: true,
    });
    const otherStudent = insertAccount(database, {
      username: 'settings-api-delete',
      role: 'client',
      spot: 'Delete Me',
      passwordHash,
    });
    const profileEditor = insertAccount(database, {
      username: 'settings-api-profile-editor',
      role: 'client',
      spot: 'Profile Editor',
      passwordHash,
    });
    const profileCreator = insertAccount(database, {
      username: 'settings-api-profile-creator',
      role: 'photographer',
      spot: 'Profile Creator',
      passwordHash,
      creator: true,
    });
    const duplicateDisplayNameUser = insertAccount(database, {
      username: 'settings-api-duplicate-name',
      role: 'client',
      spot: 'Different Name',
      passwordHash,
    });
    const otherSessionId = newSessionId();
    database.prepare(`
      INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
      VALUES (?, ?, ?, ?)
    `).run(
      otherSessionId,
      student.userId,
      student.personalIdentityId,
      Date.now() + 60 * 60 * 1000,
    );

    const settingsResponse = await request(url, '/api/settings', {
      cookie: student.cookie,
    });
    assert.equal(settingsResponse.status, 200);
    const settings = await readJson(settingsResponse);
    assert.equal(settings.faceMatchOptIn, false);
    assert.deepEqual(settings.notifications, {
      messages: true, bookings: true, likes: false, comments: false,
    });
    assert.equal(settings.appVersion, '1.0.0');

    const profileUpdateWithoutOrigin = await request(url, '/api/profile', {
      method: 'POST',
      body: { displayName: 'Profile Editor', bio: '' },
      cookie: profileEditor.cookie,
      origin: null,
    });
    assert.equal(profileUpdateWithoutOrigin.status, 403);
    for (const invalidProfile of [
      { displayName: 'A', bio: '' },
      { displayName: 'P'.repeat(41), bio: '' },
      { displayName: '   ', bio: '' },
      { displayName: '!!!', bio: '' },
      { displayName: '<b></b>', bio: '' },
      { displayName: 'Valid Name', bio: 'B'.repeat(201) },
    ]) {
      const invalidResponse = await request(url, '/api/profile', {
        method: 'POST',
        body: invalidProfile,
        cookie: profileEditor.cookie,
      });
      assert.equal(invalidResponse.status, 400, await readText(invalidResponse));
    }
    const validProfileUpdate = await request(url, '/api/profile', {
      method: 'POST',
      body: {
        displayName: '  N'.repeat(1) + '   ame  ',
        bio: 'B'.repeat(200),
        username: 'somebody-else',
        userId: student.userId,
      },
      cookie: profileEditor.cookie,
    });
    assert.equal(validProfileUpdate.status, 200, await readText(validProfileUpdate));
    const savedProfile = database.prepare(
      'SELECT username, spot, bio FROM users WHERE id = ?',
    ).get(profileEditor.userId);
    assert.equal(savedProfile.username, 'settings-api-profile-editor');
    assert.equal(savedProfile.spot, 'N ame');
    assert.equal(savedProfile.bio, 'B'.repeat(200));
    assert.equal(database.prepare(
      'SELECT spot FROM users WHERE id = ?',
    ).get(student.userId).spot, 'Student One');

    for (const displayName of ['Profile Name Two', 'Profile Name Three']) {
      const nextName = await request(url, '/api/profile', {
        method: 'POST',
        body: { displayName, bio: '' },
        cookie: profileEditor.cookie,
      });
      assert.equal(nextName.status, 200, await readText(nextName));
    }
    const fourthName = await request(url, '/api/profile', {
      method: 'POST',
      body: { displayName: 'Profile Name Four', bio: '' },
      cookie: profileEditor.cookie,
    });
    assert.equal(fourthName.status, 429, await readText(fourthName));
    assert.equal(database.prepare(
      'SELECT spot FROM users WHERE id = ?',
    ).get(profileEditor.userId).spot, 'Profile Name Three');
    assert.equal(database.prepare(`
      SELECT change_count FROM profile_name_change_days
      WHERE user_id = ? AND utc_date = ?
    `).get(profileEditor.userId, new Date().toISOString().slice(0, 10)).change_count, 3);
    const duplicateDisplayName = await request(url, '/api/profile', {
      method: 'POST',
      body: { displayName: 'Profile Creator Studio', bio: '' },
      cookie: duplicateDisplayNameUser.cookie,
    });
    assert.equal(duplicateDisplayName.status, 200, await readText(duplicateDisplayName));

    const switchCreatorIdentity = await request(url, '/api/identity', {
      method: 'POST',
      body: { identityType: 'creator' },
      cookie: profileCreator.cookie,
    });
    assert.equal(switchCreatorIdentity.status, 200, await readText(switchCreatorIdentity));
    const creatorProfileUpdate = await request(url, '/api/profile', {
      method: 'POST',
      body: { displayName: 'C'.repeat(40), bio: 'Creator bio' },
      cookie: profileCreator.cookie,
    });
    assert.equal(creatorProfileUpdate.status, 200, await readText(creatorProfileUpdate));
    const savedCreatorProfile = database.prepare(`
      SELECT business_name, bio FROM creator_profiles WHERE user_id = ?
    `).get(profileCreator.userId);
    assert.equal(savedCreatorProfile.business_name, 'C'.repeat(40));
    assert.equal(savedCreatorProfile.bio, 'Creator bio');
    const creatorPhotoUpdate = await request(url, '/profile/photo', {
      method: 'POST',
      body: { profilePhoto: await realImageDataUrl('jpeg') },
      cookie: profileCreator.cookie,
    });
    assert.equal(creatorPhotoUpdate.status, 200, await readText(creatorPhotoUpdate));
    assert.notEqual(database.prepare(
      'SELECT profile_photo FROM creator_profiles WHERE user_id = ?',
    ).get(profileCreator.userId).profile_photo, '');
    for (const spot of ['Creator Name Two', 'Creator Name Three']) {
      const nextCreatorName = await request(url, '/device', {
        method: 'POST',
        body: { online: false, spot },
        cookie: profileCreator.cookie,
      });
      assert.equal(nextCreatorName.status, 200, await readText(nextCreatorName));
    }
    const fourthCreatorName = await request(url, '/device', {
      method: 'POST',
      body: { online: false, spot: 'Creator Name Four' },
      cookie: profileCreator.cookie,
    });
    assert.equal(fourthCreatorName.status, 429, await readText(fourthCreatorName));
    assert.equal(database.prepare(
      'SELECT business_name FROM creator_profiles WHERE user_id = ?',
    ).get(profileCreator.userId).business_name, 'Creator Name Three');

    const noOrigin = await request(url, '/api/settings/notifications', {
      method: 'POST',
      body: { likes: true },
      cookie: student.cookie,
      origin: null,
    });
    assert.equal(noOrigin.status, 403);

    const preferencesResponse = await request(url, '/api/settings/notifications', {
      method: 'POST',
      body: { messages: false, likes: true },
      cookie: student.cookie,
    });
    assert.equal(preferencesResponse.status, 200);
    assert.deepEqual((await readJson(preferencesResponse)).notifications, {
      messages: false, bookings: true, likes: true, comments: false,
    });

    const optInResponse = await request(url, '/api/settings/privacy', {
      method: 'POST',
      body: { faceMatchOptIn: true },
      cookie: student.cookie,
    });
    assert.equal(optInResponse.status, 200);
    for (const format of ['jpeg', 'png']) {
      const image = await realImageDataUrl(format);
      const avatarResponse = await request(url, '/profile/photo', {
        method: 'POST',
        body: { profilePhoto: image },
        cookie: student.cookie,
      });
      assert.equal(avatarResponse.status, 200, await readText(avatarResponse));

      if (format === 'png') {
        // A stored reference photo can change at most once every 30 days,
        // and deleting face data does not reset that window (covered in the
        // face-match integration test). Backdate the last-change timestamp
        // here to simulate 30 days passing before this second format.
        const resetResponse = await request(url, '/api/settings/face-data/delete', {
          method: 'POST',
          body: {},
          cookie: student.cookie,
        });
        assert.equal(resetResponse.status, 200, await readText(resetResponse));
        database.prepare(`
          UPDATE users SET face_reference_last_changed_at = ? WHERE id = ?
        `).run(Date.now() - 31 * 24 * 60 * 60 * 1000, student.userId);
        const reOptInResponse = await request(url, '/api/settings/privacy', {
          method: 'POST',
          body: { faceMatchOptIn: true },
          cookie: student.cookie,
        });
        assert.equal(reOptInResponse.status, 200, await readText(reOptInResponse));
      }

      const saveFaceResponse = await request(url, '/save-face', {
        method: 'POST',
        body: { consent: true, referenceImage: image },
        cookie: student.cookie,
      });
      assert.equal(saveFaceResponse.status, 200, await readText(saveFaceResponse));
      assert.equal((await readJson(saveFaceResponse)).hasReferenceImage, true);
    }
    const legacyRemoveFaceResponse = await request(url, '/remove-face', {
      method: 'POST',
      body: {},
      cookie: student.cookie,
    });
    assert.equal(legacyRemoveFaceResponse.status, 200);
    assert.deepEqual(await readJson(legacyRemoveFaceResponse), {
      ok: true,
      hasReferenceImage: false,
      hasFaceId: false,
    });
    const clearedFaceData = database.prepare(`
      SELECT face_id, face_match_opt_in FROM users WHERE id = ?
    `).get(student.userId);
    assert.equal(clearedFaceData.face_id, '');
    assert.equal(clearedFaceData.face_match_opt_in, 0);

    const secondOptInResponse = await request(url, '/api/settings/privacy', {
      method: 'POST',
      body: { faceMatchOptIn: true },
      cookie: student.cookie,
    });
    assert.equal(secondOptInResponse.status, 200);
    // Deletion did not reset the 30-day window; simulate it elapsing.
    database.prepare(`
      UPDATE users SET face_reference_last_changed_at = ? WHERE id = ?
    `).run(Date.now() - 31 * 24 * 60 * 60 * 1000, student.userId);
    const reSavedFaceResponse = await request(url, '/save-face', {
      method: 'POST',
      body: {
        consent: true,
        referenceImage: await realImageDataUrl('jpeg'),
      },
      cookie: student.cookie,
    });
    assert.equal(reSavedFaceResponse.status, 200);
    const deleteFaceResponse = await request(url, '/api/settings/face-data/delete', {
      method: 'POST',
      body: {},
      cookie: student.cookie,
    });
    assert.equal(deleteFaceResponse.status, 200);
    assert.equal((await readJson(deleteFaceResponse)).faceMatchOptIn, false);

    const nobodyResponse = await request(url, '/api/settings/privacy', {
      method: 'POST',
      body: { messagePolicy: 'nobody' },
      cookie: creator.cookie,
    });
    assert.equal(nobodyResponse.status, 200);
    const message = {
      toIdentityId: creator.creatorIdentityId,
      text: 'Hello',
    };
    const deniedByPolicy = await request(url, '/send-message', {
      method: 'POST',
      body: message,
      cookie: student.cookie,
    });
    assert.equal(deniedByPolicy.status, 409);
    assert.equal((await readJson(deniedByPolicy)).error, 'This interaction is currently unavailable.');

    await request(url, '/api/settings/privacy', {
      method: 'POST',
      body: { messagePolicy: 'accepted_booking_clients' },
      cookie: creator.cookie,
    });
    const deniedWithoutBooking = await request(url, '/send-message', {
      method: 'POST',
      body: message,
      cookie: student.cookie,
    });
    assert.equal(deniedWithoutBooking.status, 409);

    database.prepare(`
      INSERT INTO bookings (
        client_id, photographer_id, event_date, event_time, details, status
      ) VALUES (?, ?, '2999-01-01', '12:00', 'Existing accepted booking', 'accepted')
    `).run(student.userId, creator.userId);
    const allowedForAcceptedClient = await request(url, '/send-message', {
      method: 'POST',
      body: message,
      cookie: student.cookie,
    });
    assert.equal(allowedForAcceptedClient.status, 201);

    const blockedResponse = await request(url, '/api/settings/blocks', {
      method: 'POST',
      body: { userId: creator.userId },
      cookie: student.cookie,
    });
    assert.equal(blockedResponse.status, 200);
    const blockedUsers = (await readJson(blockedResponse)).blockedUsers;
    assert.deepEqual(blockedUsers, [{ id: creator.userId, displayName: 'Creator One' }]);
    assert.doesNotMatch(JSON.stringify(blockedUsers), /email|phone/i);
    const blockedMessage = await request(url, '/send-message', {
      method: 'POST',
      body: message,
      cookie: student.cookie,
    });
    assert.equal(blockedMessage.status, 409);
    assert.equal((await readJson(blockedMessage)).error, 'This interaction is currently unavailable.');
    const blockedBooking = await request(url, '/book', {
      method: 'POST',
      body: {
        creatorId: creator.creatorIdentityId,
        date: '2999-01-02',
        time: '12:00',
        details: 'New booking request',
      },
      cookie: student.cookie,
    });
    assert.equal(blockedBooking.status, 409);

    const passwordChange = await request(url, '/api/settings/password', {
      method: 'POST',
      body: {
        currentPassword: 'valid-password-123',
        newPassword: 'new-valid-password-456',
      },
      cookie: student.cookie,
    });
    assert.equal(passwordChange.status, 200);
    const currentSessionStillWorks = await request(url, '/api/settings', {
      cookie: student.cookie,
    });
    assert.equal(currentSessionStillWorks.status, 200);
    const otherSessionEnded = await request(url, '/api/settings', {
      cookie: `gpc_sid=${otherSessionId}`,
    });
    assert.equal(otherSessionEnded.status, 401);

    database.prepare(`
      INSERT INTO user_reports (
        reporter_id, reporter_display_name, target_type, target_id,
        target_user_id, target_display_name, reason, snapshot_json, created_at,
        snapshot_expires_at
      ) VALUES (?, 'Student One', 'profile', ?, ?, 'Delete Me',
        'harassment', '{\"snapshot\":\"retained\"}', ?, ?)
    `).run(
      student.userId,
      String(otherStudent.userId),
      otherStudent.userId,
      Date.now(),
      Date.now() + 90 * 86400000,
    );
    const deletionSummary = await request(url, '/api/account/deletion-summary', {
      cookie: otherStudent.cookie,
    });
    assert.equal(deletionSummary.status, 200);
    const deletionSummaryBody = await readJson(deletionSummary);
    assert.match(deletionSummaryBody.retainedEvidence, /90 days/);
    assert.match(deletionSummaryBody.fileScope, /never registered/);
    assert.doesNotMatch(deletionSummaryBody.fileScope, /untracked/);
    assert.match(deletionSummaryBody.backups, /14/);
    assert.match(deletionSummaryBody.backups, /90 days/);
    assert.ok(deletionSummaryBody.willDelete.some(
      (item) => /Messages you sent/.test(item),
    ));
    const orphanName = 'avatar_11111111-1111-4111-8111-111111111111.jpg';
    const orphanPath = path.join(uploadsDirectory, orphanName);
    fs.writeFileSync(orphanPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(orphanPath, twoHoursAgo, twoHoursAgo);
    const recentName = 'avatar_22222222-2222-4222-8222-222222222222.jpg';
    const recentPath = path.join(uploadsDirectory, recentName);
    fs.writeFileSync(recentPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const deleteResponse = await request(url, '/api/account/delete', {
      method: 'POST',
      body: { confirmed: true, password: 'valid-password-123' },
      cookie: otherStudent.cookie,
    });
    assert.equal(deleteResponse.status, 200, await readText(deleteResponse));
    assert.match(deleteResponse.headers.get('set-cookie') || '', /Max-Age=0/);
    assert.equal(fs.existsSync(orphanPath), false);
    assert.equal(fs.existsSync(recentPath), true);
    fs.rmSync(recentPath, { force: true });
    assert.equal(database.prepare(
      'SELECT 1 FROM users WHERE id = ?',
    ).get(otherStudent.userId), undefined);
    assert.equal(database.prepare(
      'SELECT snapshot_json FROM user_reports WHERE target_user_id = ?',
    ).get(otherStudent.userId).snapshot_json, '{\"snapshot\":\"retained\"}');
    const deletedSessionResponse = await request(url, '/api/settings', {
      cookie: otherStudent.cookie,
    });
    assert.equal(deletedSessionResponse.status, 401);
  } finally {
    if (database) database.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(uploadsDirectory);
  }
});
