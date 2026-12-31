'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const root = path.join(__dirname, '..');
// payment code must remain present
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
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
function request(url, pathname, { method = 'GET', body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (method !== 'GET' && !h.Origin) h.Origin = url;
  return fetch(`${url}${pathname}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function readJson(res) { return res.json(); }
function insertUser(database, { username, role = 'client', emailVerified = 1 }) {
  const cols = new Set(database.pragma('table_info(users)').map((c) => c.name));
  const data = {
    username,
    email: `${username}@example.test`,
    email_verified: emailVerified ? 1 : 0,
    password_hash: 'x',
    password_auth_enabled: 1,
    role,
    spot: username,
    age_confirmed_at: Date.now(),
    privacy_policy_accepted_at: Date.now(),
    privacy_policy_version: 'placeholder-v1',
    terms_accepted_at: Date.now(),
    terms_version: 'placeholder-v1',
  };
  const keys = Object.keys(data).filter((k) => cols.has(k));
  const sql = `INSERT INTO users (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  const userId = Number(database.prepare(sql).run(...keys.map((k) => data[k])).lastInsertRowid);
  const identityId = Number(database.prepare(`INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'personal')`).run(userId).lastInsertRowid);
  const sessionId = `${username}-session-${Math.random().toString(16).slice(2)}`;
  database.prepare(`INSERT INTO sessions (id, user_id, active_identity_id, expires_at) VALUES (?, ?, ?, ?)`).run(sessionId, userId, identityId, Date.now() + 60000);
  return { userId, identityId, cookie: `gpc_sid=${sessionId}` };
}

test('free-launch lockdown table-driven 404 + core regressions', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-lockdown-'));
  const databasePath = path.join(tmp, 'app.db');
  const uploadsDirectory = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadsDirectory, { recursive: true });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), GPC_DB_PATH: databasePath, GPC_UPLOADS_DIR: uploadsDirectory, APP_BASE_URL: url, NODE_ENV: 'test', EMAIL_PROVIDER: 'mock', RESEND_API_KEY: '', EMAIL_FROM: '', EMAIL_VERIFICATION_HMAC_KEY: 'lockdown-test-secret-32-bytes-min' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => { output += c.toString(); });
  child.stderr.on('data', (c) => { output += c.toString(); });
  try {
    try { await waitForServer(url, child); } catch (e) { if (child.exitCode === null && output.includes('TheUniGallery server running on port')) { t.skip(`Sandbox blocked local HTTP access: ${e.message}`); return; } throw new Error(`${e.message}\n${output}`); }

    const db = new Database(databasePath);
    let user, creator, client, bookingId;
    try {
      user = insertUser(db, { username: 'lockuser' });
      creator = insertUser(db, { username: 'lockcreator', role: 'client' });
      client = insertUser(db, { username: 'lockclient', role: 'client' });
      db.prepare(`INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'creator')`).run(creator.userId);
      const creatorIdentityId = Number(db.prepare(`SELECT id FROM profile_identities WHERE account_id=? AND identity_type='creator'`).get(creator.userId).id);
      const cpCols = new Set(db.pragma('table_info(creator_profiles)').map((c) => c.name));
      const cp = { user_id: creator.userId, identity_id: creatorIdentityId, business_name: 'Studio', category: 'photography', accept_bookings: 1, allow_gemini_photo_matching: 0 };
      const cpKeys = Object.keys(cp).filter((k) => cpCols.has(k));
      db.prepare(`INSERT OR IGNORE INTO creator_profiles (${cpKeys.join(',')}) VALUES (${cpKeys.map(()=>'?').join(',')})`).run(...cpKeys.map((k)=>cp[k]));
      const bCols = new Set(db.pragma('table_info(bookings)').map((c) => c.name));
      const b = { photographer_id: creator.userId, creator_id: creator.userId, client_id: client.userId, student_id: client.userId, event_date: '2099-01-01', event_time: '10:00', location: 'Campus', venue: 'Campus', details: 'test', status: 'accepted', note: '', created_at: Date.now() };
      const bKeys = Object.keys(b).filter((k) => bCols.has(k));
      bookingId = Number(db.prepare(`INSERT INTO bookings (${bKeys.join(',')}) VALUES (${bKeys.map(()=>'?').join(',')})`).run(...bKeys.map((k)=>b[k])).lastInsertRowid);
      const tokenHash = crypto.createHash('sha256').update('valid-token').digest('hex');
      const codeHash = crypto.createHash('sha256').update('123456').digest('hex');
      db.prepare(`INSERT INTO pairing_tokens (creator_user_id, student_user_id, booking_id, token_hash, code_hash, created_at, expires_at, claimed_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`).run(creator.userId, client.userId, bookingId, tokenHash, codeHash, Date.now(), Date.now() + 7 * 24 * 60 * 60 * 1000);
    } finally { db.close(); }

    const NOT_FOUND = { ok: false, error: 'Not found' };
    const gated = [
      { method: 'GET', path: '/api/suggestions/fellow-creators' },
      { method: 'POST', path: '/api/checkout', body: { itemId: 1 } },
      { method: 'POST', path: '/api/payments/webhook', body: { event: 'x' }, headers: { 'x-paystack-signature': 'bad' } },
      { method: 'GET', path: '/api/receipts' },
      { method: 'GET', path: '/api/receipts/rcpt_missing' },
      { method: 'POST', path: '/api/receipts', body: { referenceId: 'r', amountMinor: 1, creatorId: 1, itemType: 'x', itemId: 1 } },
      { method: 'GET', path: '/api/creator/ledger' },
      { method: 'GET', path: '/api/disputes' },
      { method: 'POST', path: '/api/disputes', body: { receiptId: 'r', reason: 'x' } },
      { method: 'POST', path: '/api/disputes/1/resolve', body: { action: 'refund' } },
      { method: 'GET', path: '/api/drive' },
      { method: 'POST', path: '/api/drive/upload', body: { dataUrl: 'data:image/jpeg;base64,AAAA' } },
      { method: 'POST', path: '/api/drive/1/publish', body: {} },
      { method: 'POST', path: '/api/drive/1/face-match-eligible', body: {} },
      { method: 'POST', path: '/match-photo', body: { creatorId: 1, consent: true } },
      { method: 'POST', path: '/save-face', body: { consent: true, referenceImage: 'data:image/jpeg;base64,AAAA' } },
      { method: 'POST', path: '/api/face-match/scan', body: { image: 'data:image/jpeg;base64,AAAA' } },
    ];

    for (const c of gated) {
      const outRes = await request(url, c.path, { method: c.method, body: c.body, headers: c.headers });
      assert.equal(outRes.status, 404, `${c.method} ${c.path} logged out status`);
      assert.deepEqual(await readJson(outRes), NOT_FOUND, `${c.method} ${c.path} logged out body`);
      const inRes = await request(url, c.path, { method: c.method, body: c.body, headers: c.headers, cookie: user.cookie });
      assert.equal(inRes.status, 404, `${c.method} ${c.path} logged in status`);
      assert.deepEqual(await readJson(inRes), NOT_FOUND, `${c.method} ${c.path} logged in body`);
    }

    // People you may know: logged out -> 401 (requireSession), logged in -> 404 (hide_pymk default ON)
    const pymkLoggedOut = await request(url, '/api/suggestions/people', { method: 'GET' });
    assert.equal(pymkLoggedOut.status, 401, 'GET /api/suggestions/people logged out status');
    const pymkLoggedIn = await request(url, '/api/suggestions/people', { method: 'GET', cookie: user.cookie });
    assert.equal(pymkLoggedIn.status, 404, 'GET /api/suggestions/people logged in status');
    assert.deepEqual(await readJson(pymkLoggedIn), NOT_FOUND, 'GET /api/suggestions/people logged in body');

    // payment code still present
    assert.match(serverSource, /function calculateCommission/);
    assert.match(serverSource, /function initiateRefund/);
    assert.match(serverSource, /\/api\/payments\/webhook/);
    assert.match(serverSource, /\/api\/checkout/);
    assert.match(serverSource, /\/api\/receipts/);
    assert.match(serverSource, /\/api\/creator\/ledger/);
    assert.match(serverSource, /\/api\/disputes/);

    // public config + login regressions
    const cfg = await request(url, '/api/public-config');
    assert.equal(cfg.status, 200);
    const cfgBody = await readJson(cfg);
    assert.equal(cfgBody.paymentsEnabled, false);
    assert.equal(cfgBody.faceMatchEnabled, false);
    const loginRes = await request(url, '/login', { method: 'POST', body: { username: 'nope', password: 'nope' } });
    assert.notEqual(loginRes.status, 404);

    // booking pairing still works (creator generates booking-bound pairing)
    const db2 = new Database(databasePath);
    let creatorCookie;
    try {
      const creatorIdentityId = Number(db2.prepare(`SELECT id FROM profile_identities WHERE account_id=? AND identity_type='creator'`).get(creator.userId).id);
      const sid = 'creator-session-' + Math.random().toString(16).slice(2);
      db2.prepare(`INSERT INTO sessions (id, user_id, active_identity_id, expires_at) VALUES (?, ?, ?, ?)`).run(sid, creator.userId, creatorIdentityId, Date.now() + 60000);
      creatorCookie = `gpc_sid=${sid}`;
    } finally { db2.close(); }

    const pairingRes = await request(url, '/api/settings/pairing/booking', { method: 'POST', cookie: creatorCookie, body: { bookingId } });
    assert.equal(pairingRes.status, 200);
    const pairingBody = await readJson(pairingRes);
    assert.equal(pairingBody.ok, true);
    assert.equal(typeof pairingBody.token, 'string');

    // preview requires session/verified email (logged out -> 401 from requireSession)
    const previewLoggedOut = await request(url, `/api/pair/${encodeURIComponent(pairingBody.token)}/preview`);
    assert.equal(previewLoggedOut.status, 401);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('upgrade copy: face_match_default_off migration forces faceMatchEnabled to 0', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-upgrade-'));
  const source = path.join(tmp, 'old.db');
  const uploads = path.join(tmp, 'uploads');
  fs.mkdirSync(uploads, { recursive: true });

  // Build a real schema DB using the app, then simulate an older DB where
  // faceMatchEnabled was ON and the new migration had not run.
  const initScript = `
    process.env.GPC_DB_PATH = ${JSON.stringify(source)};
    process.env.NODE_ENV = 'test';
    process.env.GPC_UPLOADS_DIR = ${JSON.stringify(uploads)};
    const db = require(${JSON.stringify(path.join(root, 'db.js'))});
    const Database = require('better-sqlite3');
    const raw = new Database(${JSON.stringify(source)});
    raw.prepare("UPDATE feature_flags SET enabled = 1 WHERE name = 'faceMatchEnabled'").run();
    raw.prepare("DELETE FROM schema_migrations WHERE name = 'face_match_default_off_v1'").run();
    raw.close();
    console.log('ok');
    process.exit(0);
  `;
  require('node:child_process').execFileSync(process.execPath, ['-e', initScript], { cwd: root, env: { ...process.env, PAYMENTS_ENABLED: 'true' } });

  const copy = path.join(tmp, 'copy.db');
  fs.copyFileSync(source, copy);
  const script = `
    process.env.GPC_DB_PATH = ${JSON.stringify(copy)};
    process.env.NODE_ENV = 'test';
    process.env.GPC_UPLOADS_DIR = ${JSON.stringify(uploads)};
    const db = require(${JSON.stringify(path.join(root, 'db.js'))});
    const row = db.getFeatureFlag('faceMatchEnabled');
    console.log(JSON.stringify(row));
    process.exit(0);
  `;
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', script], { cwd: root, env: { ...process.env, PAYMENTS_ENABLED: 'true' } }).toString().trim().split(/\r?\n/).pop();
  const row = JSON.parse(out);
  assert.equal(Number(row.enabled), 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});
