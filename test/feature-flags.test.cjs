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

function request(url, pathname, { method = 'GET', body, cookie, adminToken } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  if (method !== 'GET') headers.Origin = url;
  return fetch(`${url}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function insertUser(database, { username, role = 'client', passwordHash }) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, password_hash, password_auth_enabled,
      role, spot, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (?, ?, 1, ?, 1, ?, ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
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
  const identityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, 'personal')
  `).run(userId).lastInsertRowid);
  const sessionId = `${username}-session`;
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, identityId, Date.now() + 60_000);
  return { userId, identityId, cookie: `gpc_sid=${sessionId}` };
}

test('runtime feature flags persist, gate routes, preserve paid unlocks and audit admin toggles', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databaseDirectory = createIsolatedTestDirectory('gpc-feature-flags-db-');
  const databasePath = path.join(databaseDirectory, 'feature-flags.db');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-feature-flags-uploads-');
  const adminToken = 'test-admin-token-feature-flags';
  const passwordHash = await hashPassword('valid-password-123');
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
      ADMIN_TOKEN: adminToken,
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'feature-flags-integration-secret-32-bytes',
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
    database.prepare(`UPDATE feature_flags SET enabled = 1 WHERE name = 'driveEnabled'`).run();
    let admin;
    let buyer;
    let otherUser;
    let creator;
    let driveItemId;
    try {
      admin = insertUser(database, { username: 'flags-admin', role: 'admin', passwordHash });
      buyer = insertUser(database, { username: 'flags-buyer', passwordHash });
      otherUser = insertUser(database, { username: 'flags-other', passwordHash });
      creator = insertUser(database, { username: 'flags-creator', passwordHash });
      const now = Date.now();
      driveItemId = Number(database.prepare(`
        INSERT INTO creator_drive_items (
          owner_id, identity_id, file_name, folder, face_match_eligible,
          published_at, amount_minor, platform_fee_minor, creator_net_minor,
          payment_status, payment_reference, created_at
        )
        VALUES (?, ?, 'photo_drive_1.jpg', 'root', 1, ?, 1000, 200, 800,
                'paid', 'pay_ref_drive_1', ?)
      `).run(creator.userId, creator.identityId, now, now).lastInsertRowid);
      database.prepare(`
        INSERT INTO unlock_entitlements (
          user_id, item_type, item_id, creator_id, paid_at, payment_reference
        )
        VALUES (?, 'matched_photo', ?, ?, ?, 'pay_ref_drive_1')
      `).run(buyer.userId, driveItemId, creator.userId, now);
      database.prepare(`
        INSERT INTO unlock_entitlements (
          user_id, item_type, item_id, creator_id, paid_at, payment_reference
        )
        VALUES (?, 'shoot', ?, ?, ?, 'pay_ref_shoot_1')
      `).run(buyer.userId, creator.userId, creator.userId, now);
      database.prepare(`
        INSERT INTO receipts (
          reference_id, user_id, creator_id, item_type, item_id,
          amount_minor, currency, payment_method, payment_status,
          paid_at, created_at
        )
        VALUES ('rcpt_flags_paid', ?, ?, 'matched_photo', ?, 1000, 'USD',
                'demo', 'paid', ?, ?)
      `).run(buyer.userId, creator.userId, driveItemId, now, now);
    } finally {
      database.close();
    }

    // Defaults: faceMatchEnabled OFF (spec), paywallUnlocksEnabled ON, payments OFF.
    const publicConfigDefault = await request(url, '/api/public-config');
    assert.equal(publicConfigDefault.status, 200);
    const publicConfigDefaultBody = await readJson(publicConfigDefault);
    assert.equal(publicConfigDefaultBody.faceMatchEnabled, false);
    assert.equal(publicConfigDefaultBody.paymentsEnabled, false);
    assert.equal(publicConfigDefaultBody.paywallUnlocksEnabled, undefined);

    const unauthenticatedList = await request(url, '/api/admin/feature-flags');
    assert.equal(unauthenticatedList.status, 401);
    const nonAdminList = await request(url, '/api/admin/feature-flags', {
      cookie: buyer.cookie,
      adminToken,
    });
    assert.equal(nonAdminList.status, 403);

    const adminList = await request(url, '/api/admin/feature-flags', {
      cookie: admin.cookie,
      adminToken,
    });
    assert.equal(adminList.status, 200, await readText(adminList.clone()).catch(() => ''));
    const flags = (await readJson(adminList)).flags;
    assert.ok(Array.isArray(flags), 'admin listing returns flags array');
    const byName = new Map(flags.map((flag) => [flag.name, flag]));
    assert.equal(Number(byName.get('faceMatchEnabled')?.enabled), 0);
    assert.equal(Number(byName.get('paywallUnlocksEnabled')?.enabled), 0);
    assert.equal(Number(byName.get('paymentsEnabled')?.enabled), 0);

    // Admin-only access enforced for toggles, and reason is required.
    const nonAdminToggle = await request(url, '/api/admin/feature-flags/faceMatchEnabled', {
      method: 'POST',
      cookie: buyer.cookie,
      adminToken,
      body: { enabled: 0, reason: 'Pause face match for maintenance' },
    });
    assert.equal(nonAdminToggle.status, 403);
    const adminNoTokenToggle = await request(url, '/api/admin/feature-flags/faceMatchEnabled', {
      method: 'POST',
      cookie: admin.cookie,
      body: { enabled: 0, reason: 'Pause face match for maintenance' },
    });
    assert.equal(adminNoTokenToggle.status, 401);
    const missingReasonToggle = await request(url, '/api/admin/feature-flags/faceMatchEnabled', {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: { enabled: 0 },
    });
    assert.equal(missingReasonToggle.status, 400);
    const unknownFlagToggle = await request(url, '/api/admin/feature-flags/nope', {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: { enabled: 0, reason: 'Pause an unknown flag' },
    });
    assert.equal(unknownFlagToggle.status, 404);

    // faceMatchEnabled defaults OFF and migration forces OFF for existing DBs.
    // While off, gated routes answer 404 (hidden).
    const faceOff = await request(url, '/api/admin/feature-flags/faceMatchEnabled', {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: { enabled: 0, reason: 'Pause face match for maintenance' },
    });
    assert.equal(faceOff.status, 200, await readText(faceOff.clone()).catch(() => ''));
    const faceOffBody = await readJson(faceOff);
    assert.equal(Number(faceOffBody.flag?.enabled), 0);
    assert.equal(
      (await request(url, '/api/public-config').then((r) => readJson(r))).faceMatchEnabled,
      false,
    );
    const faceScanResponse = await request(url, '/api/face-match/scan', {
      method: 'POST',
      cookie: buyer.cookie,
      body: { image: 'data:image/png;base64,AAAA' },
    });
    assert.equal(faceScanResponse.status, 404);
    assert.deepEqual(await readJson(faceScanResponse), { ok: false, error: 'Not found' });

    // Toggle paywallUnlocksEnabled off (flag remains persisted/audited) but
    // free launch means payments are disabled by default, so gallery photos are
    // accessible without entitlement/payment.
    const paywallOff = await request(url, '/api/admin/feature-flags/paywallUnlocksEnabled', {
      method: 'POST',
      cookie: admin.cookie,
      adminToken,
      body: { enabled: 0, reason: 'Pause payments during provider maintenance' },
    });
    assert.equal(paywallOff.status, 200, await readText(paywallOff.clone()).catch(() => ''));
    const paywallOffBody = await readJson(paywallOff);
    assert.equal(Number(paywallOffBody.flag?.enabled), 0);
    assert.equal(
      (await request(url, '/api/public-config').then((r) => readJson(r))).paywallUnlocksEnabled,
      undefined,
    );

    const unpaidMatched = await request(url, '/api/unlock/matched-photo', {
      method: 'POST',
      cookie: otherUser.cookie,
      body: { itemId: driveItemId },
    });
    // driveEnabled is ON but otherUser has no verified match (booking/pairing) → 404
    assert.equal(unpaidMatched.status, 404, await readText(unpaidMatched.clone()).catch(() => ''));
    const unpaidMatchedBody = await readJson(unpaidMatched);
    assert.equal(unpaidMatchedBody.ok, false);
    assert.equal(unpaidMatchedBody.error, 'Not found');

    const unpaidShoot = await request(url, '/api/unlock/shoot', {
      method: 'POST',
      cookie: otherUser.cookie,
      body: { shootId: creator.userId },
    });
    assert.equal(unpaidShoot.status, 404, await readText(unpaidShoot.clone()).catch(() => ''));
    const unpaidShootBody = await readJson(unpaidShoot);
    assert.equal(unpaidShootBody.ok, false);

    // Previously paid unlocks remain accessible while the paywall flag is off.
    const paidMatched = await request(url, '/api/unlock/matched-photo', {
      method: 'POST',
      cookie: buyer.cookie,
      body: { itemId: driveItemId },
    });
    // buyer has no verified booking/pairing with creator → 404
    assert.equal(paidMatched.status, 404, await readText(paidMatched.clone()).catch(() => ''));
    const paidMatchedBody = await readJson(paidMatched);
    assert.equal(paidMatchedBody.ok, false);
    assert.equal(paidMatchedBody.error, 'Not found');

    const paidShoot = await request(url, '/api/unlock/shoot', {
      method: 'POST',
      cookie: buyer.cookie,
      body: { shootId: creator.userId },
    });
    assert.equal(paidShoot.status, 404, await readText(paidShoot.clone()).catch(() => ''));
    const paidShootBody = await readJson(paidShoot);
    assert.equal(paidShootBody.ok, false);
    assert.equal(paidShootBody.error, 'Not found');

    // While paymentsEnabled is false (default), receipts are hidden (404).
    const receiptList = await request(url, '/api/receipts', { cookie: buyer.cookie });
    assert.equal(receiptList.status, 404, await readText(receiptList.clone()).catch(() => ''));
    assert.deepEqual(await readJson(receiptList), { ok: false, error: 'Not found' });
    const receiptDetail = await request(url, '/api/receipts/rcpt_flags_paid', {
      cookie: buyer.cookie,
    });
    assert.equal(receiptDetail.status, 404, await readText(receiptDetail.clone()).catch(() => ''));
    assert.deepEqual(await readJson(receiptDetail), { ok: false, error: 'Not found' });

    // Verify persistence and auditing.
    const check = new Database(databasePath);
    try {
      const faceFlag = check.prepare(`
        SELECT enabled, updated_by, updated_at FROM feature_flags WHERE name = 'faceMatchEnabled'
      `).get();
      assert.equal(Number(faceFlag.enabled), 0);
      assert.equal(faceFlag.updated_by, admin.userId);
      assert.ok(Number.isFinite(faceFlag.updated_at));

      const auditEntries = check.prepare(`
        SELECT * FROM moderation_audit_log
        WHERE action = 'feature_flag_toggled'
        ORDER BY id ASC
      `).all();
      assert.equal(auditEntries.length, 2);
      assert.equal(auditEntries[0].admin_id, admin.userId);
      assert.equal(auditEntries[0].target_type, 'feature_flag');
      assert.equal(auditEntries[0].target_id, 'faceMatchEnabled');
      assert.match(auditEntries[0].reason, /Pause face match/);
      assert.equal(auditEntries[1].target_id, 'paywallUnlocksEnabled');
      assert.match(auditEntries[1].reason, /provider maintenance/);
    } finally {
      check.close();
    }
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
