'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

const root = path.join(__dirname, '..');

function runDatabaseInitialization(databasePath) {
  return spawnSync(process.execPath, [
    '-e',
    `require(${JSON.stringify(path.join(root, 'db.js'))});`,
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
}

test('moderation migration backs up an existing database and is idempotent', () => {
  const databasePath = path.join(
    __dirname,
    `moderation-migration-${process.pid}-${Date.now()}.db`,
  );
  let backupPaths = [];

  try {
    const initialRun = runDatabaseInitialization(databasePath);
    assert.equal(initialRun.status, 0, initialRun.stderr);

    const database = new Database(databasePath);
    try {
      const userId = database.prepare(`
        INSERT INTO users (username, email, password_hash, role, spot)
        VALUES ('migration-creator', 'migration@example.test', 'hash', 'client', 'Creator')
      `).run().lastInsertRowid;
      const identityId = database.prepare(`
        INSERT INTO profile_identities (account_id, identity_type)
        VALUES (?, 'creator')
      `).run(userId).lastInsertRowid;
      database.prepare(`
        INSERT INTO creator_profiles (
          identity_id, user_id, business_name, business_name_key, profile_photo,
          category, hourly_rate, accept_bookings, gear
        )
        VALUES (?, ?, 'Migration Studio', 'migration studio', '', 'Portrait', 4567, 0, '[]')
      `).run(identityId, userId);
      database.exec(`
        DROP TABLE moderation_audit_log;
        DROP TABLE account_suspensions;
        DROP TABLE user_reports;
        DELETE FROM schema_migrations WHERE name = 'admin_moderation_v1';
        DELETE FROM schema_migrations WHERE name = 'moderation_file_retention_v1';
      `);
    } finally {
      database.close();
    }

    const migratedRun = runDatabaseInitialization(databasePath);
    assert.equal(migratedRun.status, 0, migratedRun.stderr);
    backupPaths = [...migratedRun.stdout.matchAll(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/g,
    )].map((match) => match[1]);
    assert.ok(backupPaths.length >= 2, migratedRun.stdout);
    for (const backupPath of backupPaths) {
      assert.equal(fs.existsSync(backupPath), true);
    }

    const backup = new Database(backupPaths[0]);
    try {
      assert.equal(backup.prepare(`
        SELECT COUNT(*) AS count FROM sqlite_master
        WHERE type = 'table' AND name = 'user_reports'
      `).get().count, 0);
    } finally {
      backup.close();
    }

    const repeatRun = runDatabaseInitialization(databasePath);
    assert.equal(repeatRun.status, 0, repeatRun.stderr);
    assert.doesNotMatch(repeatRun.stdout, /pre-migration backup/);

    const verified = new Database(databasePath);
    try {
      assert.equal(verified.prepare(`
        SELECT hourly_rate FROM creator_profiles WHERE business_name = ?
      `).get('Migration Studio').hourly_rate, 4567);
      assert.equal(verified.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations
        WHERE name = 'admin_moderation_v1'
      `).get().count, 1);
      assert.equal(verified.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations
        WHERE name = 'moderation_file_retention_v1'
      `).get().count, 1);
      assert.ok(verified.pragma('table_info(user_reports)')
        .some((column) => column.name === 'removed_file_path'));
      for (const table of [
        'user_reports',
        'moderation_audit_log',
        'account_suspensions',
      ]) {
        assert.ok(verified.prepare(`
          SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?
        `).get(table));
      }
      assert.deepEqual(verified.pragma('foreign_key_check'), []);
    } finally {
      verified.close();
    }
  } finally {
    for (const file of [...backupPaths, databasePath].filter(Boolean)) {
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${file}${suffix}`, { force: true });
      }
    }
    cleanupDatabaseArtifacts(databasePath);
  }
});
