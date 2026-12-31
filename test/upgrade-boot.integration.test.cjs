'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('node:net');
const Database = require('better-sqlite3');
const test = require('node:test');
const { readJson, readText } = require('./helpers/response-body.cjs');

const root = path.join(__dirname, '..');
const LEGACY_COMMIT = '5fa2cf4';

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve) => listener.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForServer(url, child, getOutput) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Test server exited during startup.\n${getOutput()}`);
    }
    try {
      const response = await fetch(`${url}/api/session`);
      if (response.status === 401) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Test server did not become ready.\n${getOutput()}`);
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once('exit', resolve);
  });
}

// Starts the current server against the given database with payments and
// Creator Drive disabled (the free build default), runs fn, then stops it.
async function withServer({ databasePath, uploadsDirectory }, fn) {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
      PAYMENTS_ENABLED: '',
      DRIVE_ENABLED: '',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'upgrade-boot-test-secret-32-bytes',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  try {
    await waitForServer(url, child, () => output);
    return await fn({ url, child, getOutput: () => output });
  } finally {
    await stopServer(child);
    assert.doesNotMatch(output, /SqliteError|no such table|no such column/i, output);
  }
}

async function exerciseRoutes(url, cookie) {
  const loggedOut = await fetch(`${url}/api/session`);
  assert.equal(loggedOut.status, 401);

  const sessionResponse = await fetch(`${url}/api/session`, { headers: { Cookie: cookie } });
  assert.equal(sessionResponse.status, 200, await readText(sessionResponse));
  const sessionBody = await readJson(sessionResponse);
  assert.equal(sessionBody.authenticated, true);

  // One booking route (list bookings for the signed-in member identity).
  const bookingsResponse = await fetch(`${url}/bookings`, { headers: { Cookie: cookie } });
  assert.equal(bookingsResponse.status, 200, await readText(bookingsResponse));
  const bookingsBody = JSON.parse(await readText(bookingsResponse));
  assert.ok(Array.isArray(bookingsBody.bookings));

  // One Map route (same-origin mutation on personal map sharing).
  const mapResponse = await fetch(`${url}/api/map-sharing`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      Origin: url,
    },
    body: JSON.stringify({ mode: 'ghost' }),
  });
  assert.equal(mapResponse.status, 200, await readText(mapResponse));
  const mapBody = JSON.parse(await readText(mapResponse));
  assert.equal(mapBody.ok, true);
  assert.equal(mapBody.sharingMode, 'ghost');

  return { bookings: bookingsBody.bookings, session: sessionBody };
}

function insertFreshMarker(databasePath, username, sessionId) {
  const database = new Database(databasePath);
  database.pragma('busy_timeout = 5000');
  try {
    const now = Date.now();
    const passwordHash = crypto.createHash('sha256').update('marker-password').digest('hex');
    const userId = Number(database.prepare(`
      INSERT INTO users (
        username, email, email_verified, password_hash, password_auth_enabled,
        role, spot, age_confirmed_at,
        privacy_policy_accepted_at, privacy_policy_version,
        terms_accepted_at, terms_version
      )
      VALUES (?, ?, 1, ?, 1, 'client', ?, ?, ?, 'placeholder-v1', ?, 'placeholder-v1')
    `).run(
      username,
      `${username}@example.test`,
      passwordHash,
      username,
      now,
      now,
      now,
    ).lastInsertRowid);
    const identityId = Number(database.prepare(`
      INSERT INTO profile_identities (account_id, identity_type)
      VALUES (?, 'personal')
    `).run(userId).lastInsertRowid);
    database.prepare(`
      INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
      VALUES (?, ?, ?, ?)
    `).run(sessionId, userId, identityId, now + 86_400_000);
    return { userId, identityId, cookie: `gpc_sid=${sessionId}` };
  } finally {
    database.close();
  }
}

function readTableNames(databasePath) {
  const database = new Database(databasePath, { readonly: true });
  try {
    return database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table'
    `).all().map((row) => row.name).sort();
  } finally {
    database.close();
  }
}

function addLegacyPaymentTables(databasePath) {
  const database = new Database(databasePath);
  try {
    const now = Date.now();
    database.exec(`
      CREATE TABLE receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference_id TEXT UNIQUE NOT NULL,
        user_id INTEGER NOT NULL,
        creator_id INTEGER NOT NULL,
        item_type TEXT NOT NULL,
        item_id INTEGER NOT NULL,
        amount_minor INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'USD',
        payment_method TEXT NOT NULL,
        payment_status TEXT NOT NULL DEFAULT 'pending',
        paid_at INTEGER,
        created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE creator_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        creator_id INTEGER NOT NULL,
        receipt_id INTEGER REFERENCES receipts(id) ON DELETE SET NULL,
        gross_minor INTEGER NOT NULL DEFAULT 0,
        platform_fee_minor INTEGER NOT NULL DEFAULT 0,
        net_minor INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE feature_flags (
        name TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER,
        updated_by INTEGER
      );
    `);
    database.prepare(`
      INSERT INTO receipts (
        reference_id, user_id, creator_id, item_type, item_id, amount_minor,
        currency, payment_method, payment_status, paid_at, created_at
      )
      VALUES ('rcpt_legacy_paid', 1, 2, 'shoot', 2, 5000, 'USD', 'paystack', 'paid', ?, ?)
    `).run(now, now);
    database.prepare(`
      INSERT INTO creator_ledger (
        creator_id, receipt_id, gross_minor, platform_fee_minor, net_minor, status, created_at
      )
      VALUES (2, 1, 5000, 1000, 4000, 'pending', ?)
    `).run(now);
    database.prepare(`
      INSERT INTO feature_flags (name, enabled, updated_at, updated_by)
      VALUES ('paymentsEnabled', 0, ?, NULL)
    `).run(now);
  } finally {
    database.close();
  }
}

function assertLegacyDataIntact(databasePath) {
  const database = new Database(databasePath, { readonly: true });
  try {
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM users WHERE username = 'legacy-user'`).get().c, 1);
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM users`).get().c, 2);
    const booking = database.prepare(`SELECT details FROM bookings WHERE details = 'Legacy booking'`).get();
    assert.equal(booking?.details, 'Legacy booking');
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE id = 'legacy-session'`).get().c, 1);
  } finally {
    database.close();
  }
}

function assertNoGatedTablesCreated(databasePath) {
  const tables = readTableNames(databasePath);
  for (const gated of [
    'receipts', 'creator_ledger', 'unlock_entitlements', 'payouts', 'disputes',
    'feature_flags', 'creator_drive_items',
  ]) {
    assert.equal(tables.includes(gated), false, `${gated} should not be created while payments/drive are off`);
  }
}

function createLegacyDatabase(worktreePath, databasePath) {
  const initScript = `
    const db = require('./db.js');
    const userId = Number(db.insertUser({
      username: 'legacy-user',
      email: 'legacy@example.test',
      password_hash: 'legacy-hash',
      role: 'client',
      spot: 'Legacy User',
      phone: '',
    }));
    const otherId = Number(db.insertUser({
      username: 'legacy-creator',
      email: 'legacy-creator@example.test',
      password_hash: 'legacy-hash',
      role: 'client',
      spot: 'Legacy Creator',
      phone: '',
    }));
    const now = Date.now();
    db.db.prepare(\`
      UPDATE users
      SET email_verified = 1,
          age_confirmed_at = ?,
          privacy_policy_accepted_at = ?,
          privacy_policy_version = 'placeholder-v1',
          terms_accepted_at = ?,
          terms_version = 'placeholder-v1'
      WHERE id IN (?, ?)
    \`).run(now, now, now, userId, otherId);
    db.insertSession({ id: 'legacy-session', user_id: userId, expires_at: Date.now() + 86400000 });
    db.db.prepare("INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details) VALUES (?, ?, '2099-01-01', '10:00', 'Legacy booking')").run(userId, otherId);
    db.db.pragma('wal_checkpoint(TRUNCATE)');
    db.db.close();
    console.log('legacy-db-ready');
  `;
  const result = spawnSync(process.execPath, ['-e', initScript], {
    cwd: worktreePath,
    env: {
      ...process.env,
      NODE_PATH: path.join(root, 'node_modules'),
      GPC_DB_PATH: databasePath,
      NODE_ENV: 'test',
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `legacy init failed: ${result.stdout}\n${result.stderr}`);
}

test('fresh database: server boots twice, core routes answer, data stays intact', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-upgrade-fresh-'));
  const databasePath = path.join(tmp, 'fresh.db');
  const uploadsDirectory = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadsDirectory, { recursive: true });

  try {
    let marker;
    await withServer({ databasePath, uploadsDirectory }, async ({ url }) => {
      marker = insertFreshMarker(databasePath, 'fresh-user', 'fresh-session');
      const first = await exerciseRoutes(url, marker.cookie);
      assert.equal(first.bookings.length, 0);
    });

    const afterFirst = new Database(databasePath);
    afterFirst.prepare(`
      INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details)
      VALUES (?, ?, '2099-01-02', '11:00', 'Fresh booking')
    `).run(marker.userId, marker.userId);
    afterFirst.close();
    assert.equal(readTableNames(databasePath).includes('receipts'), false);

    await withServer({ databasePath, uploadsDirectory }, async ({ url }) => {
      const second = await exerciseRoutes(url, marker.cookie);
      assert.equal(second.bookings.length, 1);
      assert.equal(second.bookings[0].details, 'Fresh booking');
    });

    const check = new Database(databasePath, { readonly: true });
    try {
      assert.equal(check.prepare(`SELECT COUNT(*) AS c FROM users WHERE username = 'fresh-user'`).get().c, 1);
      assert.equal(check.prepare(`SELECT COUNT(*) AS c FROM bookings WHERE details = 'Fresh booking'`).get().c, 1);
    } finally {
      check.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test(`legacy database built from ${LEGACY_COMMIT} worktree: server boots twice without payment tables`, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-upgrade-legacy-'));
  const worktreePath = path.join(tmp, 'worktree');
  const databasePath = path.join(tmp, 'legacy.db');
  const uploadsDirectory = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadsDirectory, { recursive: true });
  const cookie = 'gpc_sid=legacy-session';

  const add = spawnSync('git', ['worktree', 'add', '--detach', worktreePath, LEGACY_COMMIT], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(add.status, 0, `git worktree add failed: ${add.stdout}\n${add.stderr}`);

  try {
    createLegacyDatabase(worktreePath, databasePath);
    const legacyTables = readTableNames(databasePath);
    for (const absent of ['receipts', 'creator_ledger', 'unlock_entitlements', 'payouts', 'disputes', 'feature_flags', 'creator_drive_items']) {
      assert.equal(legacyTables.includes(absent), false, `legacy DB should not have ${absent}`);
    }

    for (let run = 1; run <= 2; run += 1) {
      await withServer({ databasePath, uploadsDirectory }, async ({ url }) => {
        const result = await exerciseRoutes(url, cookie);
        assert.equal(result.session.user.username, 'legacy-user');
        assert.equal(result.bookings.length, 1);
        assert.equal(result.bookings[0].details, 'Legacy booking');
      });
      assertLegacyDataIntact(databasePath);
      assertNoGatedTablesCreated(databasePath);
    }
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: root, encoding: 'utf8' });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('half-migrated database with some payment tables: server boots twice and leaves them untouched', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-upgrade-half-'));
  const worktreePath = path.join(tmp, 'worktree');
  const sourcePath = path.join(tmp, 'legacy-source.db');
  const databasePath = path.join(tmp, 'half.db');
  const uploadsDirectory = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadsDirectory, { recursive: true });
  const cookie = 'gpc_sid=legacy-session';

  const add = spawnSync('git', ['worktree', 'add', '--detach', worktreePath, LEGACY_COMMIT], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(add.status, 0, `git worktree add failed: ${add.stdout}\n${add.stderr}`);

  try {
    createLegacyDatabase(worktreePath, sourcePath);
    fs.copyFileSync(sourcePath, databasePath);
    addLegacyPaymentTables(databasePath);

    for (let run = 1; run <= 2; run += 1) {
      await withServer({ databasePath, uploadsDirectory }, async ({ url }) => {
        const result = await exerciseRoutes(url, cookie);
        assert.equal(result.session.user.username, 'legacy-user');
        assert.equal(result.bookings.length, 1);
        assert.equal(result.bookings[0].details, 'Legacy booking');
      });

      assertLegacyDataIntact(databasePath);
      const database = new Database(databasePath, { readonly: true });
      try {
        const receipt = database.prepare(`SELECT * FROM receipts WHERE reference_id = 'rcpt_legacy_paid'`).get();
        assert.ok(receipt);
        assert.equal(receipt.amount_minor, 5000);
        assert.equal(receipt.payment_status, 'paid');
        const receiptColumns = database.pragma('table_info(receipts)').map((column) => column.name);
        assert.equal(receiptColumns.includes('idempotency_key'), false, 'payment migration must stay off');
        const ledger = database.prepare(`SELECT * FROM creator_ledger WHERE receipt_id = ?`).get(receipt.id);
        assert.ok(ledger);
        assert.equal(ledger.gross_minor, 5000);
        assert.equal(ledger.net_minor, 4000);
        const flag = database.prepare(`SELECT enabled FROM feature_flags WHERE name = 'paymentsEnabled'`).get();
        assert.equal(Number(flag.enabled), 0);
        const migrations = database.prepare(`SELECT name FROM schema_migrations`).all().map((row) => row.name);
        assert.equal(migrations.includes('payments_schema_v2'), false);
        assert.equal(migrations.includes('payouts_table_v1'), false);
        assert.equal(migrations.includes('disputes_table_v1'), false);
      } finally {
        database.close();
      }
      const tables = readTableNames(databasePath);
      assert.equal(tables.includes('payouts'), false);
      assert.equal(tables.includes('disputes'), false);
      assert.equal(tables.includes('unlock_entitlements'), false);
    }
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: root, encoding: 'utf8' });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
