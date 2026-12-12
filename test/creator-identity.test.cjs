'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

process.env.GPC_DB_PATH = ':memory:';
const db = require('../db');

test('identity switching is scoped to the stored session and keeps creator IDs separate', () => {
  const firstUserId = Number(db.insertUser({
    username: 'identity-student',
    email: 'identity-student@example.test',
    password_hash: 'test-hash',
    role: 'client',
    spot: 'Personal Name',
    phone: '',
  }));
  const secondUserId = Number(db.insertUser({
    username: 'identity-other',
    email: 'identity-other@example.test',
    password_hash: 'test-hash',
    role: 'client',
    spot: 'Other Person',
    phone: '',
  }));
  const personal = db.findPersonalIdentityByAccountId(firstUserId);
  const otherPersonal = db.findPersonalIdentityByAccountId(secondUserId);
  db.insertSession({
    id: 'identity-session-one',
    user_id: firstUserId,
    expires_at: Date.now() + 60_000,
  });
  db.insertSession({
    id: 'identity-session-two',
    user_id: firstUserId,
    expires_at: Date.now() + 60_000,
  });

  const creator = db.saveCreatorProfile({
    user_id: firstUserId,
    business_name: 'North Studio',
    business_name_key: 'north studio',
    profile_photo: 'data:image/jpeg;base64,/9j/2Q==',
    category: 'Portrait',
    bio: '',
    hourly_rate: 4050,
    accept_bookings: 0,
    gear: JSON.stringify(['Camera body', 'Tripod']),
  });

  assert.notEqual(creator.identity_id, firstUserId);
  assert.notEqual(creator.identity_id, personal.id);
  assert.equal(creator.hourly_rate, 4050);
  assert.equal(creator.gear, JSON.stringify(['Camera body', 'Tripod']));
  assert.equal(db.isCreatorBusinessNameAvailable('north studio', firstUserId), true);
  assert.equal(db.isCreatorBusinessNameAvailable('north studio', secondUserId), false);
  assert.equal(db.setSessionIdentity(
    'identity-session-one',
    firstUserId,
    creator.identity_id,
  ), 1);
  assert.equal(db.setSessionIdentity(
    'identity-session-one',
    firstUserId,
    otherPersonal.id,
  ), 0);
  assert.equal(db.setSessionIdentity(
    'identity-session-one',
    firstUserId,
    personal.id,
  ), 1);
  assert.equal(db.creatorAvailabilityToggleRequired(firstUserId), true);
  assert.equal(db.setSessionIdentity(
    'identity-session-one',
    firstUserId,
    creator.identity_id,
  ), 1);
  assert.equal(db.creatorAvailabilityToggleRequired(firstUserId), true);
  assert.equal(db.setCreatorAvailabilityToggleRequired(firstUserId, false), 1);
  assert.equal(db.creatorAvailabilityToggleRequired(firstUserId), false);
  assert.equal(db.setSessionIdentity(
    'identity-session-one',
    firstUserId,
    personal.id,
  ), 1);
  assert.equal(db.creatorAvailabilityToggleRequired(firstUserId), true);
  assert.equal(db.setSessionIdentity(
    'identity-session-one',
    firstUserId,
    creator.identity_id,
  ), 1);
  assert.equal(db.creatorAvailabilityToggleRequired(firstUserId), true);

  const creatorSession = db.findSession('identity-session-one');
  const personalSession = db.findSession('identity-session-two');
  assert.equal(creatorSession.user.activeIdentityType, 'creator');
  assert.equal(creatorSession.user.activeIdentityId, creator.identity_id);
  assert.equal(creatorSession.user.creatorProfile.businessName, 'North Studio');
  assert.equal(creatorSession.user.creatorProfile.hourlyRateMinor, 4050);
  assert.equal(creatorSession.user.creatorProfile.gear, JSON.stringify(['Camera body', 'Tripod']));
  assert.equal(personalSession.user.activeIdentityType, 'personal');
  assert.equal(personalSession.user.activeIdentityId, personal.id);

  const postId = Number(db.insertPost({
    owner_id: firstUserId,
    identity_id: personal.id,
    identity_type: 'personal',
    photo_filename: 'identity-post.jpg',
    caption: 'Personal post',
  }));
  const listedPost = db.listPosts(10).find((post) => post.id === postId);
  assert.deepEqual(listedPost, {
    id: postId,
    identity_id: personal.id,
    identity_type: 'personal',
    photo_filename: 'identity-post.jpg',
    caption: 'Personal post',
    preset: '',
    created_at: listedPost.created_at,
  });
  assert.equal(Object.hasOwn(listedPost, 'owner_id'), false);
  db.db.prepare(`
    INSERT INTO post_likes (post_id, actor_identity_id, actor_identity_type)
    VALUES (?, ?, ?)
  `).run(postId, creator.identity_id, 'creator');
  db.db.prepare(`
    INSERT INTO post_comments (
      post_id, actor_identity_id, actor_identity_type, body
    ) VALUES (?, ?, ?, ?)
  `).run(postId, creator.identity_id, 'creator', 'Creator comment');
  assert.throws(() => db.db.prepare(`
    INSERT INTO post_likes (post_id, actor_identity_id, actor_identity_type)
    VALUES (?, ?, ?)
  `).run(postId, personal.id, 'creator'), /FOREIGN KEY constraint failed/);

  assert.throws(() => db.saveCreatorProfile({
    user_id: secondUserId,
    business_name: 'north studio',
    business_name_key: 'north studio',
    profile_photo: 'data:image/jpeg;base64,/9j/2Q==',
    category: 'Portrait',
    bio: '',
    hourly_rate: null,
    accept_bookings: 0,
  }), /UNIQUE constraint failed/);
});

test('Creator profile migration backs up, converts legacy rates, and passes foreign-key checks', () => {
  const databasePath = path.join(
    __dirname,
    `creator-profile-migration-${process.pid}-${Date.now()}.db`,
  );
  const dbModulePath = path.join(__dirname, '..', 'db.js');
  const prepareLegacyProfile = spawnSync(process.execPath, [
    '-e',
    `
      const store = require(${JSON.stringify(dbModulePath)});
      const userId = Number(store.insertUser({
        username: 'migration-creator',
        email: 'migration-creator@example.test',
        password_hash: 'test-hash',
        role: 'client',
        spot: '',
        phone: '',
      }));
      store.saveCreatorProfile({
        user_id: userId,
        business_name: 'Migration Studio',
        business_name_key: 'migration studio',
        profile_photo: 'stored-photo',
        category: 'Photographer',
        bio: '',
        hourly_rate: 125,
        accept_bookings: 0,
      });
      store.db.pragma('foreign_keys = OFF');
      store.db.exec(\`
        CREATE TABLE creator_profiles_legacy (
          identity_id INTEGER PRIMARY KEY,
          identity_type TEXT NOT NULL DEFAULT 'creator' CHECK (identity_type = 'creator'),
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          business_name TEXT NOT NULL,
          business_name_key TEXT NOT NULL UNIQUE,
          profile_photo TEXT NOT NULL,
          category TEXT NOT NULL,
          bio TEXT NOT NULL DEFAULT '',
          hourly_rate INTEGER CHECK (hourly_rate IS NULL OR hourly_rate BETWEEN 1 AND 100000),
          accept_bookings INTEGER NOT NULL DEFAULT 0 CHECK (accept_bookings IN (0, 1)),
          created_at TEXT NOT NULL,
          FOREIGN KEY (identity_id, identity_type)
            REFERENCES profile_identities(id, identity_type) ON DELETE CASCADE,
          FOREIGN KEY (identity_id, user_id)
            REFERENCES profile_identities(id, account_id) ON DELETE CASCADE
        );
        INSERT INTO creator_profiles_legacy (
          identity_id, identity_type, user_id, business_name, business_name_key,
          profile_photo, category, bio, hourly_rate, accept_bookings, created_at
        )
        SELECT identity_id, identity_type, user_id, business_name, business_name_key,
               profile_photo, category, bio, hourly_rate, accept_bookings, created_at
        FROM creator_profiles;
        DROP TABLE creator_profiles;
        ALTER TABLE creator_profiles_legacy RENAME TO creator_profiles;
        DELETE FROM schema_migrations WHERE name = 'creator_profile_details_v1';
      \`);
      store.db.close();
    `,
  ], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
  assert.equal(
    prepareLegacyProfile.status,
    0,
    `${prepareLegacyProfile.stdout}\n${prepareLegacyProfile.stderr}`,
  );

  let backupPath;
  try {
    const migration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(dbModulePath)});`,
    ], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, GPC_DB_PATH: databasePath },
    });
    backupPath = migration.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.equal(migration.status, 0, `${migration.stdout}\n${migration.stderr}`);
    assert.ok(backupPath, migration.stdout);

    const migratedDatabase = new Database(databasePath);
    try {
      assert.deepEqual(migratedDatabase.pragma('foreign_key_check'), []);
      assert.equal(migratedDatabase.pragma('foreign_keys')[0].foreign_keys, 1);
      assert.deepEqual(migratedDatabase.prepare(`
        SELECT hourly_rate, gear, message_policy
        FROM creator_profiles WHERE business_name = 'Migration Studio'
      `).get(), {
        hourly_rate: 12500,
        gear: '[]',
        message_policy: 'everyone',
      });
      assert.equal(migratedDatabase.prepare(`
        SELECT 1 FROM schema_migrations WHERE name = 'creator_profile_details_v1'
      `).get() !== undefined, true);
    } finally {
      migratedDatabase.close();
    }

    const secondMigration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(path.join(__dirname, '..', 'db.js'))});`,
    ], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, GPC_DB_PATH: databasePath },
    });
    assert.equal(
      secondMigration.status,
      0,
      `${secondMigration.stdout}\n${secondMigration.stderr}`,
    );
    const migratedAgain = new Database(databasePath);
    try {
      assert.equal(migratedAgain.prepare(`
        SELECT hourly_rate FROM creator_profiles WHERE business_name = 'Migration Studio'
      `).get().hourly_rate, 12500);
      assert.deepEqual(migratedAgain.pragma('foreign_key_check'), []);
    } finally {
      migratedAgain.close();
    }

    const backupDatabase = new Database(backupPath);
    try {
      assert.deepEqual(backupDatabase.prepare(`
        SELECT hourly_rate FROM creator_profiles WHERE business_name = 'Migration Studio'
      `).get(), { hourly_rate: 125 });
      assert.equal(
        backupDatabase.pragma('table_info(creator_profiles)')
          .some((column) => column.name === 'gear'),
        false,
      );
    } finally {
      backupDatabase.close();
    }
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('Creator profile rebuild preserves Settings Stage A message policy', () => {
  const databasePath = path.join(
    __dirname,
    `creator-profile-policy-migration-${process.pid}-${Date.now()}.db`,
  );
  const dbModulePath = path.join(__dirname, '..', 'db.js');
  const setup = spawnSync(process.execPath, [
    '-e',
    `
      const store = require(${JSON.stringify(dbModulePath)});
      const userId = Number(store.insertUser({
        username: 'policy-migration-creator',
        email: 'policy-migration-creator@example.test',
        password_hash: 'test-hash',
        role: 'client',
        spot: '',
        phone: '',
      }));
      store.saveCreatorProfile({
        user_id: userId,
        business_name: 'Policy Migration Studio',
        business_name_key: 'policy migration studio',
        profile_photo: 'stored-photo',
        category: 'Photographer',
        bio: '',
        hourly_rate: null,
        accept_bookings: 0,
      });
      store.setCreatorMessagePolicy(userId, 'nobody');
      store.db.prepare(
        "DELETE FROM schema_migrations WHERE name = 'creator_profile_details_v1'",
      ).run();
      store.db.close();
    `,
  ], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
  assert.equal(setup.status, 0, `${setup.stdout}\n${setup.stderr}`);

  try {
    const migration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(dbModulePath)}).db.close();`,
    ], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, GPC_DB_PATH: databasePath },
    });
    assert.equal(migration.status, 0, `${migration.stdout}\n${migration.stderr}`);

    const migrated = new Database(databasePath);
    try {
      assert.equal(migrated.prepare(`
        SELECT message_policy FROM creator_profiles
        WHERE business_name = 'Policy Migration Studio'
      `).get().message_policy, 'nobody');
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('legacy accounts and posts migrate to personal identities while preserving admin', () => {
  const databasePath = path.join(
    __dirname,
    `creator-identity-migration-${process.pid}-${Date.now()}.db`,
  );
  const legacyDatabase = new Database(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT,
      email_verified INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT NOT NULL,
      role TEXT CHECK (role IS NULL OR role IN ('photographer', 'client', 'admin')),
      spot TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      verified INTEGER NOT NULL DEFAULT 0,
      allow_gemini INTEGER NOT NULL DEFAULT 0,
      face_id TEXT NOT NULL DEFAULT '',
      hourly_rate INTEGER NOT NULL DEFAULT 0,
      profile_photo TEXT NOT NULL DEFAULT '',
      accept_bookings INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      photo_filename TEXT NOT NULL UNIQUE,
      caption TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    INSERT INTO users (username, email, password_hash, role, spot, bio, hourly_rate, profile_photo)
    VALUES
      ('legacy-creator', 'legacy-creator@example.test', 'hash', 'photographer',
       'Old Business Name', 'Old bio', 125, 'old-photo'),
      ('legacy-student', 'legacy-student@example.test', 'hash', 'client',
       'Student Personal Name', '', 0, 'student-photo'),
      ('legacy-admin', 'legacy-admin@example.test', 'hash', 'admin',
       'Admin Name', '', 0, '');
    INSERT INTO sessions (id, user_id, expires_at) VALUES
      ('legacy-creator-session', 1, 9999999999999),
      ('legacy-admin-session', 3, 9999999999999);
    INSERT INTO posts (owner_id, photo_filename, caption)
    VALUES (1, 'legacy-post.jpg', 'Existing post');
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
    assert.equal(migration.status, 0, `${migration.stdout}\n${migration.stderr}`);
    assert.ok(backupPath, migration.stdout);

    const migratedDatabase = new Database(databasePath);
    try {
      assert.deepEqual(migratedDatabase.pragma('foreign_key_check'), []);
      assert.equal(migratedDatabase.pragma('foreign_keys')[0].foreign_keys, 1);
      assert.deepEqual(migratedDatabase.prepare(`
        SELECT username, role FROM users ORDER BY id
      `).all(), [
        { username: 'legacy-creator', role: 'client' },
        { username: 'legacy-student', role: 'client' },
        { username: 'legacy-admin', role: 'admin' },
      ]);
      assert.equal(migratedDatabase.prepare(`
        SELECT COUNT(*) AS count
        FROM profile_identities
        WHERE identity_type = 'creator'
      `).get().count, 0);
      assert.equal(migratedDatabase.prepare(`
        SELECT COUNT(*) AS count
        FROM profile_identities
        WHERE identity_type = 'personal'
      `).get().count, 3);
      assert.deepEqual(migratedDatabase.prepare(`
        SELECT identity_type, caption
        FROM posts WHERE photo_filename = 'legacy-post.jpg'
      `).get(), { identity_type: 'personal', caption: 'Existing post' });
      assert.equal(migratedDatabase.prepare(`
        SELECT active_identity_id
        FROM sessions WHERE id = 'legacy-creator-session'
      `).get().active_identity_id, migratedDatabase.prepare(`
        SELECT id FROM profile_identities
        WHERE account_id = 1 AND identity_type = 'personal'
      `).get().id);
      assert.deepEqual(
        migratedDatabase.prepare(`
          SELECT spot, bio, hourly_rate, profile_photo
          FROM users WHERE id = 1
        `).get(),
        {
          spot: 'Old Business Name',
          bio: 'Old bio',
          hourly_rate: 125,
          profile_photo: 'old-photo',
        },
      );
    } finally {
      migratedDatabase.close();
    }

    const backupDatabase = new Database(backupPath);
    try {
      assert.equal(backupDatabase.prepare(
        'SELECT role FROM users WHERE id = 1',
      ).get().role, 'photographer');
      assert.equal(backupDatabase.prepare(
        `SELECT COUNT(*) AS count
         FROM sqlite_master WHERE type = 'table' AND name = 'profile_identities'`,
      ).get().count, 0);
    } finally {
      backupDatabase.close();
    }
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('timed Creator availability migration hides legacy rows without a future expiry', () => {
  const databasePath = path.join(
    __dirname,
    `creator-timed-availability-migration-${process.pid}-${Date.now()}.db`,
  );
  const dbModulePath = path.join(__dirname, '..', 'db.js');
  const seed = spawnSync(process.execPath, [
    '-e',
    `
      const store = require(${JSON.stringify(dbModulePath)});
      const userId = Number(store.insertUser({
        username: 'timed-migration-creator',
        email: 'timed-migration-creator@example.test',
        password_hash: 'test-hash',
        role: 'client',
        spot: '',
        phone: '',
      }));
      store.saveCreatorProfile({
        user_id: userId,
        business_name: 'Timed Migration Studio',
        business_name_key: 'timed migration studio',
        profile_photo: 'stored-photo',
        category: 'Portrait',
        bio: '',
        hourly_rate: 10000,
        accept_bookings: 0,
      });
      store.setCreatorAvailability(userId, true, Date.now() + 3600000);
      store.db.exec(\`
        DROP TRIGGER creator_availability_expiry_update_guard;
        UPDATE creator_profiles SET available = 1, available_until = NULL
          WHERE user_id = \${userId};
        DELETE FROM schema_migrations WHERE name = 'creator_timed_availability_v1';
      \`);
      store.db.close();
    `,
  ], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });

  let backupPath;
  try {
    assert.equal(seed.status, 0, `${seed.stdout}\n${seed.stderr}`);
    const migration = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(dbModulePath)});`,
    ], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, GPC_DB_PATH: databasePath },
    });
    backupPath = migration.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.equal(migration.status, 0, `${migration.stdout}\n${migration.stderr}`);
    assert.ok(backupPath, migration.stdout);
    assert.match(migration.stdout, /Creator timed availability migration hid 1 profile/);

    const migrated = new Database(databasePath);
    try {
      assert.deepEqual(migrated.prepare(`
        SELECT available, available_until FROM creator_profiles
        WHERE business_name = 'Timed Migration Studio'
      `).get(), { available: 0, available_until: null });
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }

    const rerun = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(dbModulePath)});`,
    ], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, GPC_DB_PATH: databasePath },
    });
    assert.equal(rerun.status, 0, `${rerun.stdout}\n${rerun.stderr}`);
    assert.doesNotMatch(rerun.stdout, /Creator timed availability migration hid/);
  } finally {
    cleanupDatabaseArtifacts(databasePath);
  }
});

test('Creator availability expiry hides the profile and returns its account id', () => {
  const userId = Number(db.insertUser({
    username: 'expiry-creator',
    email: 'expiry-creator@example.test',
    password_hash: 'test-hash',
    role: 'client',
    spot: '',
    phone: '',
  }));
  db.saveCreatorProfile({
    user_id: userId,
    business_name: 'Expiry Studio',
    business_name_key: 'expiry studio',
    profile_photo: 'stored-photo',
    category: 'Portrait',
    bio: '',
    hourly_rate: 10000,
    accept_bookings: 0,
  });
  const expiresAt = Date.now() + 1000;
  assert.equal(db.setCreatorAvailability(userId, true, expiresAt), 1);
  assert.deepEqual(db.expireCreatorAvailability(expiresAt - 1), []);
  assert.deepEqual(db.expireCreatorAvailability(expiresAt), [userId]);
  const profile = db.findCreatorProfileByUserId(userId);
  assert.equal(profile.available, 0);
  assert.equal(profile.available_until, null);
});
