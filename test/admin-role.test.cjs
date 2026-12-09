'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

process.env.GPC_DB_PATH = ':memory:';
const db = require('../db');

test('admin role is stored in the database and loaded from the session', () => {
  const userId = db.insertUser({
    username: 'admin-role-test',
    email: 'admin-role-test@example.test',
    password_hash: 'test-hash',
    role: null,
    spot: '',
    phone: '',
  });
  assert.equal(db.setUserRole(userId, 'admin'), 1);
  db.insertSession({
    id: 'admin-role-test-session',
    user_id: userId,
    expires_at: Date.now() + 60_000,
  });

  assert.equal(db.findSession('admin-role-test-session').user.role, 'admin');
});

test('existing role schema migrates to allow admin without losing sessions', () => {
  const databasePath = path.join(
    __dirname,
    `admin-role-migration-${process.pid}-${Date.now()}.db`,
  );
  const legacyDatabase = new Database(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('photographer', 'client')),
      spot TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
      allow_gemini INTEGER NOT NULL DEFAULT 0 CHECK (allow_gemini IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    INSERT INTO users (username, email, password_hash, role)
    VALUES ('legacy-admin', 'legacy-admin@example.test', 'test-hash', 'client');
    INSERT INTO sessions (id, user_id, expires_at)
    VALUES ('legacy-admin-session', 1, 9999999999999);
  `);
  legacyDatabase.close();
  let backupPath;

  try {
    const migration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(path.join(__dirname, '..', 'db.js'))});`,
    ], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, GPC_DB_PATH: databasePath },
    });
    backupPath = migration.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.ok(backupPath, migration.stdout);
    assert.equal(migration.status, 0, migration.stderr);

    const backupDatabase = new Database(backupPath);
    try {
      assert.equal(
        backupDatabase.prepare(
          'SELECT role FROM users WHERE username = ?',
        ).get('legacy-admin').role,
        'client',
      );
      assert.equal(
        backupDatabase.pragma('table_info(users)')
          .some((column) => column.name === 'email_verified'),
        false,
      );
      assert.throws(() => backupDatabase.prepare(
        "UPDATE users SET role = 'admin' WHERE username = 'legacy-admin'",
      ).run());
    } finally {
      backupDatabase.close();
    }

    const migratedDatabase = new Database(databasePath);
    try {
      assert.equal(migratedDatabase.prepare(
        "UPDATE users SET role = 'admin' WHERE username = 'legacy-admin'",
      ).run().changes, 1);
      assert.equal(
        migratedDatabase.prepare(
          'SELECT COUNT(*) AS count FROM sessions WHERE id = ?',
        ).get('legacy-admin-session').count,
        1,
      );
      assert.equal(
        migratedDatabase.prepare(
          'SELECT email_verified FROM users WHERE username = ?',
        ).get('legacy-admin').email_verified,
        0,
      );
      assert.equal(migratedDatabase.pragma('foreign_keys')[0].foreign_keys, 1);
      assert.deepEqual(migratedDatabase.pragma('foreign_key_check'), []);
    } finally {
      migratedDatabase.close();
    }
  } finally {
    if (backupPath) {
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${backupPath}${suffix}`, { force: true });
      }
    }
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
    cleanupDatabaseArtifacts(databasePath);
  }
});
