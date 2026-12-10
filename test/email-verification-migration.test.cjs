'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

const root = path.join(__dirname, '..');
process.env.GPC_DB_PATH = ':memory:';
const store = require('../db');

test('email verification records the verification timestamp', () => {
  const userId = Number(store.insertUser({
    username: 'verified-timestamp-user',
    email: 'verified-timestamp@example.test',
    password_hash: 'test-hash',
    role: 'client',
    spot: 'Personal',
    phone: '',
  }));
  store.upsertEmailVerificationCode({
    user_id: userId,
    code_hash: 'expected-code-hash',
    salt: 'expected-salt',
    expires_at: Date.now() + 60_000,
    last_sent_at: Date.now(),
  });

  assert.equal(store.markEmailVerified(userId, 'expected-code-hash'), 1);
  const user = store.db.prepare(`
    SELECT email_verified, verified_at FROM users WHERE id = ?
  `).get(userId);
  assert.equal(user.email_verified, 1);
  assert.match(user.verified_at, /^\d{4}-\d{2}-\d{2}T/);
});

test('email timestamp migration backs up data, normalizes emails, and keeps accounts and sessions', () => {
  const databasePath = path.join(
    root,
    `email-verification-migration-${process.pid}-${Date.now()}.db`,
  );
  const setupScript = `
    const store = require(${JSON.stringify(path.join(root, 'db.js'))});
    const userId = Number(store.insertUser({
      username: 'legacy-email-user',
      email: 'Legacy.User@Example.Test',
      password_hash: 'test-hash',
      role: 'client',
      spot: 'Personal',
      phone: ''
    }));
    const adminId = Number(store.insertUser({
      username: 'legacy-email-admin',
      email: 'Admin@Example.Test',
      password_hash: 'test-hash',
      role: 'admin',
      spot: 'Admin',
      phone: ''
    }));
    store.db.prepare(
      "UPDATE users SET email_verified = 1, verified_at = '2026-01-01T00:00:00.000Z' WHERE id IN (?, ?)"
    ).run(userId, adminId);
    store.insertSession({
      id: 'legacy-email-session',
      user_id: userId,
      expires_at: Date.now() + 60000
    });
    store.db.exec(
      "ALTER TABLE users DROP COLUMN verified_at; " +
      "DELETE FROM schema_migrations WHERE name = 'email_verification_timestamp_v1';"
    );
    store.db.close();
  `;
  const env = { ...process.env, GPC_DB_PATH: databasePath };
  let backupPath;

  try {
    const setup = spawnSync(process.execPath, ['-e', setupScript], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(setup.status, 0, `${setup.stdout}\n${setup.stderr}`);

    const migration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(path.join(root, 'db.js'))});`,
    ], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(migration.status, 0, `${migration.stdout}\n${migration.stderr}`);
    backupPath = migration.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.ok(backupPath, migration.stdout);

    const migrated = new Database(databasePath);
    try {
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
      assert.equal(migrated.pragma('foreign_keys')[0].foreign_keys, 1);
      assert.deepEqual(migrated.prepare(`
        SELECT username, email, email_verified, verified_at, role
        FROM users
        ORDER BY username
      `).all(), [
        {
          username: 'legacy-email-admin',
          email: 'admin@example.test',
          email_verified: 0,
          verified_at: null,
          role: 'admin',
        },
        {
          username: 'legacy-email-user',
          email: 'legacy.user@example.test',
          email_verified: 0,
          verified_at: null,
          role: 'client',
        },
      ]);
      assert.equal(migrated.prepare(
        'SELECT COUNT(*) AS count FROM sessions WHERE id = ?',
      ).get('legacy-email-session').count, 1);
      assert.ok(migrated.prepare(`
        SELECT 1 FROM schema_migrations
        WHERE name = 'email_verification_timestamp_v1'
      `).get());
    } finally {
      migrated.close();
    }

    const backup = new Database(backupPath);
    try {
      assert.deepEqual(backup.prepare(`
        SELECT email, email_verified
        FROM users
        WHERE username = 'legacy-email-user'
      `).get(), {
        email: 'Legacy.User@Example.Test',
        email_verified: 1,
      });
    } finally {
      backup.close();
    }
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('email normalization collisions abort before mutation and retain the backup', () => {
  const databasePath = path.join(
    root,
    `email-verification-collision-${process.pid}-${Date.now()}.db`,
  );
  const dbModulePath = path.join(root, 'db.js');
  const setupScript = `
    const store = require(${JSON.stringify(dbModulePath)});
    const ids = [
      Number(store.insertUser({
        username: 'collision-one',
        email: 'Collision@Example.Test',
        password_hash: 'test-hash',
        role: 'client',
        spot: 'One',
        phone: ''
      })),
      Number(store.insertUser({
        username: 'collision-two',
        email: ' collision@example.test ',
        password_hash: 'test-hash',
        role: 'admin',
        spot: 'Two',
        phone: ''
      })),
    ];
    store.db.prepare(
      'UPDATE users SET email_verified = 1 WHERE id IN (?, ?)'
    ).run(...ids);
    store.db.exec(
      "ALTER TABLE users DROP COLUMN verified_at; " +
      "DELETE FROM schema_migrations WHERE name = 'email_verification_timestamp_v1';"
    );
    console.log(JSON.stringify({ ids }));
    store.db.close();
  `;
  const env = { ...process.env, GPC_DB_PATH: databasePath };
  let backupPath;

  try {
    const setup = spawnSync(process.execPath, ['-e', setupScript], {
      cwd: root,
      encoding: 'utf8',
      env,
    });

    assert.equal(setup.status, 0, `${setup.stdout}\n${setup.stderr}`);
    const ids = JSON.parse(setup.stdout.trim().split(/\r?\n/).at(-1)).ids;

    const migration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(dbModulePath)});`,
    ], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    const output = `${migration.stdout}\n${migration.stderr}`;
    backupPath = migration.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.notEqual(migration.status, 0, output);
    assert.ok(backupPath, output);
    assert.match(output, /Email normalization migration stopped before changing data/);
    assert.match(output, new RegExp(`Affected account IDs: ${ids.join(', ')}`));
    assert.match(output, /Manually assign a distinct valid email/);
    assert.doesNotMatch(output, /collision@example\.test/i);

    for (const candidatePath of [databasePath, backupPath]) {
      const database = new Database(candidatePath);
      try {
        assert.deepEqual(database.prepare(`
          SELECT username, email, email_verified
          FROM users
          WHERE id IN (?, ?)
          ORDER BY id
        `).all(...ids), [
          {
            username: 'collision-one',
            email: 'Collision@Example.Test',
            email_verified: 1,
          },
          {
            username: 'collision-two',
            email: ' collision@example.test ',
            email_verified: 1,
          },
        ]);
      } finally {
        database.close();
      }
    }

    const unchanged = new Database(databasePath);
    try {
      assert.equal(
        unchanged.pragma('table_info(users)').some((column) => column.name === 'verified_at'),
        false,
      );
      assert.equal(unchanged.prepare(`
        SELECT 1 FROM schema_migrations
        WHERE name = 'email_verification_timestamp_v1'
      `).get(), undefined);
    } finally {
      unchanged.close();
    }
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('pending-registration schema migration is idempotent and preserves foreign keys', () => {
  const databasePath = path.join(
    root,
    `pending-registration-migration-${process.pid}-${Date.now()}.db`,
  );
  const dbModulePath = path.join(root, 'db.js');
  const env = { ...process.env, GPC_DB_PATH: databasePath };

  try {
    for (let run = 0; run < 2; run += 1) {
      const migration = spawnSync(process.execPath, [
        '-e',
        `const store = require(${JSON.stringify(dbModulePath)}); store.db.close();`,
      ], {
        cwd: root,
        encoding: 'utf8',
        env,
      });
      assert.equal(migration.status, 0, `${migration.stdout}\n${migration.stderr}`);
    }

    const migrated = new Database(databasePath);
    try {
      const columns = migrated.pragma('table_info(pending_registrations)');
      assert.equal(columns.filter((column) => column.name === 'existing_email').length, 1);
      assert.equal(migrated.prepare(`
        SELECT COUNT(*) AS count
        FROM schema_migrations
        WHERE name = 'pending_registration_v2'
      `).get().count, 1);
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('pending registration stores code state and atomically creates a verified personal account', () => {
  const timestamp = Date.now();
  const tokenHash = `pending-db-test-${process.pid}`;
  store.upsertPendingRegistration({
    email: 'pending-db-test@example.test',
    username: 'pending-db-test',
    spot: 'Pending DB Test',
    password_hash: 'test-password-hash',
    phone: '',
    flow_token_hash: tokenHash,
    existing_email: 0,
    age_confirmed_at: timestamp,
    privacy_policy_accepted_at: timestamp,
    privacy_policy_version: 'test-v1',
    code_hash: 'hmac-sha256:' + 'a'.repeat(64),
    salt: 'b'.repeat(32),
    code_expires_at: timestamp + 60_000,
    attempts: 0,
    last_sent_at: timestamp,
    expires_at: timestamp + 24 * 60 * 60 * 1000,
    created_at: timestamp,
  });

  const attempt = store.consumePendingRegistrationAttempt(
    tokenHash,
    timestamp + 1,
    5,
  );
  assert.equal(attempt.status, 'ready');
  assert.equal(attempt.registration.attempts, 1);
  const userId = store.completePendingRegistration(
    tokenHash,
    'hmac-sha256:' + 'a'.repeat(64),
    timestamp + 2,
  );
  assert.equal(Number.isSafeInteger(userId), true);
  const user = store.db.prepare(`
    SELECT username, email, email_verified, role, age_confirmed_at
    FROM users WHERE id = ?
  `).get(userId);
  assert.deepEqual(user, {
    username: 'pending-db-test',
    email: 'pending-db-test@example.test',
    email_verified: 1,
    role: null,
    age_confirmed_at: timestamp,
  });
  assert.equal(store.db.prepare(`
    SELECT identity_type FROM profile_identities
    WHERE account_id = ? AND identity_type = 'personal'
  `).get(userId).identity_type, 'personal');
});
