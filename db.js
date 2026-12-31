'use strict';

// Payment and Creator Drive schema/code are gated at start-up. They stay off
// unless explicitly enabled with an environment variable set to "true".
// This keeps databases without payment tables booting cleanly in the free build.
const PAYMENTS_ENABLED = process.env.PAYMENTS_ENABLED === 'true';
const DRIVE_ENABLED = process.env.DRIVE_ENABLED === 'true';
const FEATURE_FLAGS_SCHEMA_ENABLED = PAYMENTS_ENABLED || DRIVE_ENABLED;

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const databasePath = process.env.GPC_DB_PATH
  ? (process.env.GPC_DB_PATH === ':memory:'
    ? ':memory:'
    : path.resolve(__dirname, process.env.GPC_DB_PATH))
  : path.join(__dirname, 'gpc.db');
const databaseExisted = databasePath !== ':memory:' && fs.existsSync(databasePath);
const db = new Database(databasePath);
let preMigrationBackupPath = null;
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

function backupDatabaseBeforeUserRoleMigration() {
  if (!databaseExisted || !fs.existsSync(databasePath)) return;
  if (preMigrationBackupPath) return preMigrationBackupPath;

  preMigrationBackupPath = createDatabaseBackup('users table rebuild');
  return preMigrationBackupPath;
}

function backupDatabaseBeforeCreatorProfileMigration() {
  return createDatabaseBackup('Creator profile migration');
}

function backupDatabaseBeforeEmailVerificationMigration() {
  return createDatabaseBackup('email verification migration');
}

function backupDatabaseBeforeModerationMigration() {
  return createDatabaseBackup('moderation migration');
}

function backupDatabaseBeforeModerationFileMigration() {
  return createDatabaseBackup('moderation file retention migration');
}

function createDatabaseBackup(migrationName) {
  if (!databaseExisted || !fs.existsSync(databasePath)) return null;

  const checkpoint = db.pragma('wal_checkpoint(TRUNCATE)')[0];
  if (!checkpoint || checkpoint.busy !== 0) {
    throw new Error(`Could not checkpoint the database before the ${migrationName}.`);
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  let backupPath = `${databasePath}.${timestamp}.bak`;
  let suffix = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = `${databasePath}.${timestamp}-${suffix}.bak`;
    suffix += 1;
  }
  fs.copyFileSync(databasePath, backupPath, fs.constants.COPYFILE_EXCL);
  console.info(`[DB] Created pre-migration backup: ${backupPath}`);
  cleanupOldMigrationBackups(databasePath);
  return backupPath;
}

const MIGRATION_BACKUP_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

// Deletes pre-migration .bak copies older than 90 days next to the database,
// including the newest copy once it passes 90 days. Returns removed paths.
function cleanupOldMigrationBackups(
  targetDatabasePath = databasePath,
  now = Date.now(),
) {
  if (targetDatabasePath === ':memory:') return [];
  const directory = path.dirname(targetDatabasePath);
  const prefix = `${path.basename(targetDatabasePath)}.`;
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const backups = names
    .filter((name) => name.startsWith(prefix) && name.endsWith('.bak'))
    .map((name) => {
      const filePath = path.join(directory, name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      return { filePath, mtimeMs };
    })
    .sort((first, second) => second.mtimeMs - first.mtimeMs ||
      (second.filePath < first.filePath ? -1 : second.filePath > first.filePath ? 1 : 0));
  const removed = [];
  backups.forEach((backup) => {
    const tooOld = now - backup.mtimeMs > MIGRATION_BACKUP_RETENTION_MS;
    if (tooOld) {
      fs.rmSync(backup.filePath, { force: true });
      removed.push(backup.filePath);
    }
  });
  return removed;
}

function migrationRequiredBeforeSchemaInitialization() {
  const usersExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'
  `).get();
  if (!usersExists) return false;

  const columns = db.prepare('PRAGMA table_info(users)').all();
  const columnNames = new Set(columns.map((column) => column.name));
  const roleColumn = columns.find((column) => column.name === 'role');
  const tableSql = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'
  `).get()?.sql || '';
  const roleSchemaCurrent = !roleColumn?.notnull &&
    tableSql.includes("'admin'") && columnNames.has('email_verified');
  const migrationTable = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'
  `).get();
  const identityMigrationApplied = migrationTable && db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = 'separate_creator_identity_v1'
  `).get();
  const requiredColumns = [
    'email',
    'email_verified',
    'face_id',
    'hourly_rate',
    'profile_photo',
    'accept_bookings',
  ];
  return !roleSchemaCurrent || !identityMigrationApplied ||
    requiredColumns.some((column) => !columnNames.has(column));
}

if (databaseExisted && migrationRequiredBeforeSchemaInitialization()) {
  backupDatabaseBeforeUserRoleMigration();
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT,
    email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
    verified_at TEXT,
    password_hash TEXT NOT NULL,
    password_auth_enabled INTEGER NOT NULL DEFAULT 1
      CHECK (password_auth_enabled IN (0, 1)),
    google_subject TEXT,
    role TEXT CHECK (role IS NULL OR role IN ('photographer', 'client', 'admin')),
    spot TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    age_confirmed_at INTEGER,
    privacy_policy_accepted_at INTEGER,
    privacy_policy_version TEXT NOT NULL DEFAULT '',
    terms_accepted_at INTEGER,
    terms_version TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
    allow_gemini INTEGER NOT NULL DEFAULT 0 CHECK (allow_gemini IN (0, 1)),
    face_id TEXT NOT NULL DEFAULT '',
    hourly_rate INTEGER NOT NULL DEFAULT 0,
    profile_photo TEXT NOT NULL DEFAULT '',
    accept_bookings INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS google_auth_states (
    state_hash TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('login', 'link', 'unlink', 'delete')),
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    CHECK (
      (purpose = 'login' AND user_id IS NULL) OR
      (purpose IN ('link', 'unlink', 'delete') AND user_id IS NOT NULL)
    )
  );

  CREATE TABLE IF NOT EXISTS google_onboarding_tokens (
    token_hash TEXT PRIMARY KEY,
    google_subject TEXT NOT NULL,
    email TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    photographer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_date TEXT NOT NULL,
    event_time TEXT NOT NULL,
    details TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'accepted', 'declined')),
    completed_at INTEGER,
    amount_minor INTEGER NOT NULL DEFAULT 0,
    platform_fee_minor INTEGER NOT NULL DEFAULT 0,
    creator_net_minor INTEGER NOT NULL DEFAULT 0,
    payment_status TEXT NOT NULL DEFAULT 'pending',
    payment_reference TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS profile_name_change_days (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    utc_date TEXT NOT NULL,
    change_count INTEGER NOT NULL CHECK (change_count BETWEEN 1 AND 3),
    PRIMARY KEY (user_id, utc_date)
  );

  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    photo_filename TEXT NOT NULL UNIQUE,
    caption TEXT NOT NULL DEFAULT '' CHECK (length(caption) <= 280),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS bookings_photographer_id_idx ON bookings(photographer_id);
  CREATE INDEX IF NOT EXISTS bookings_client_id_idx ON bookings(client_id);
  CREATE INDEX IF NOT EXISTS posts_owner_id_created_at_idx
    ON posts(owner_id, created_at DESC, id DESC);
`);

// Databases created before a column existed need it added in place.
// SQLite cannot add a UNIQUE column to an existing table via ALTER TABLE.
// This function strips UNIQUE (and other unsupported constraints) from the
// definition, adds the column, then creates a proper UNIQUE INDEX (with
// duplicate reporting).  It throws a clear error for constraints SQLite
// cannot add to an existing table (e.g. PRIMARY KEY, REFERENCES with
// a non‑NULL default).
function ensureColumn(table, column, definition) {
  // --- detect SQLite‑incompatible clauses ---
  const upper = definition.toUpperCase();

  // ----- UNIQUE -------------------------------------------------------
  // SQLite cannot add a UNIQUE column to an existing table via ALTER TABLE.
  // First check if the column already exists; if not, add it without UNIQUE
  // then create the partial unique index.
  if (upper.includes('UNIQUE')) {
    // Check if the column already exists in the table.
    const columns = db.prepare(`PRAGMA table_info(${table})`).all()
      .map((entry) => entry.name);
    if (!columns.includes(column)) {
      // Add the column without UNIQUE so the ALTER TABLE succeeds.
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition.replace(/\bUNIQUE\b/gi, '').replace(/\s{2,}/g, ' ').trim()}`);
    }

    // Now check for duplicate non-NULL values before creating a unique index.
    // If the column was just added, there are no rows yet, so this is safe.
    const existing = db.prepare(`SELECT ${column} FROM ${table} WHERE ${column} IS NOT NULL GROUP BY ${column} HAVING COUNT(*) > 1`).all();
    if (existing.length) {
      // Report only the count of duplicate groups — never the values themselves.
      const dupCount = existing.length;
      throw new Error(`ensureColumn: duplicates found in ${table}.${column}: ${dupCount} duplicate value${dupCount !== 1 ? 's' : ''}. Remove/fix duplicates then re‑run the migration, or create a non‑unique index manually.`);
    }

    // Create a partial unique index so NULLs are allowed but no two non‑NULL values repeat.
    try {
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_${column}_unique ON ${table} (${column}) WHERE ${column} IS NOT NULL`);
    } catch (e) {
      // If the index already exists (idempotent re‑run), that’s fine.
      if (!e.message || !e.message.includes('already exists')) throw e;
    }
    return;
  }

  // ----- PRIMARY KEY ---------------------------------------------------
  // SQLite does not allow adding a PRIMARY KEY to an existing table.
  if (upper.includes('PRIMARY KEY')) {
    throw new Error(`ensureColumn: cannot add a PRIMARY KEY column to an existing table (${table}.${column}). Add the column first, then create a unique index manually.`);
  }

  // ----- REFERENCES with non‑NULL default ----------------------------
  // SQLite does not support adding a column with REFERENCES … DEFAULT … 
  // to an existing table.
  const refMatch = definition.match(/REFERENCES\s+\w+/i);
  if (refMatch && upper.includes('DEFAULT')) {
    throw new Error(`ensureColumn: cannot add a column with REFERENCES and a DEFAULT to an existing table (${table}.${column}). Add the column first, then add the foreign‑key constraint manually.`);
  }

  // ----- Normal case: just add the column ----------------------------
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
    .map((entry) => entry.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('users', 'face_id', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'hourly_rate', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'profile_photo', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'accept_bookings', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'email', 'TEXT');
ensureColumn('bookings', 'completed_at', 'INTEGER');
// Booking payment columns are read/written by core booking queries in every
// release, so they remain part of the core bookings schema.
ensureColumn('bookings', 'paid_at', 'INTEGER');
ensureColumn('bookings', 'amount_minor', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('bookings', 'platform_fee_minor', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('bookings', 'creator_net_minor', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('bookings', 'payment_status', "TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded'))");
ensureColumn('bookings', 'payment_reference', 'TEXT UNIQUE');

function ensureUserRoleSchema() {
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  const roleColumn = userColumns.find((column) => column.name === 'role');
  const hasEmailVerifiedColumn = userColumns.some(
    (column) => column.name === 'email_verified',
  );
  const tableSql = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'
  `).get()?.sql || '';
  if (!roleColumn?.notnull && tableSql.includes("'admin'") &&
      hasEmailVerifiedColumn) return;

  backupDatabaseBeforeUserRoleMigration();
  db.pragma('foreign_keys = OFF');
  try {
    const emailVerifiedExpression = hasEmailVerifiedColumn ? 'email_verified' : '0';
    db.transaction(() => {
      db.exec(`
        CREATE TABLE users_role_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          email TEXT,
          email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
          password_hash TEXT NOT NULL,
          role TEXT CHECK (role IS NULL OR role IN ('photographer', 'client', 'admin')),
          spot TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          bio TEXT NOT NULL DEFAULT '',
          verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
          allow_gemini INTEGER NOT NULL DEFAULT 0 CHECK (allow_gemini IN (0, 1)),
          face_id TEXT NOT NULL DEFAULT '',
          hourly_rate INTEGER NOT NULL DEFAULT 0,
          profile_photo TEXT NOT NULL DEFAULT '',
          accept_bookings INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        )
      `);
      db.exec(`
        INSERT INTO users_role_migration (
          id, username, email, email_verified, password_hash, role, spot, phone, bio, verified,
          allow_gemini, face_id, hourly_rate, profile_photo, accept_bookings,
          created_at
        )
        SELECT
          id, username, email, ${emailVerifiedExpression}, password_hash, role, spot, phone, bio, verified,
          allow_gemini, face_id, hourly_rate, profile_photo, accept_bookings,
          created_at
        FROM users
      `);
      db.exec('DROP TABLE users');
      db.exec('ALTER TABLE users_role_migration RENAME TO users');
    })();

    const violations = db.pragma('foreign_key_check');
    if (violations.length > 0) {
      throw new Error('Database role migration left invalid foreign-key references.');
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

ensureUserRoleSchema();

function ensureIdentityModelSchema() {
  const migrationTable = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'
  `).get();
  if (migrationTable && db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = 'separate_creator_identity_v1'
  `).get()) return;

  backupDatabaseBeforeUserRoleMigration();
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE TABLE profile_identities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          identity_type TEXT NOT NULL CHECK (identity_type IN ('personal', 'creator')),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          UNIQUE (account_id, identity_type),
          UNIQUE (id, identity_type),
          UNIQUE (id, account_id)
        );

        INSERT INTO profile_identities (account_id, identity_type)
        SELECT id, 'personal' FROM users;

        UPDATE users
        SET role = 'client'
        WHERE role IS NULL OR role = 'photographer';

        CREATE TABLE creator_profiles (
          identity_id INTEGER PRIMARY KEY,
          identity_type TEXT NOT NULL DEFAULT 'creator'
            CHECK (identity_type = 'creator'),
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          business_name TEXT NOT NULL
            CHECK (business_name = trim(business_name) AND length(business_name) BETWEEN 2 AND 60),
          business_name_key TEXT NOT NULL UNIQUE,
          profile_photo TEXT NOT NULL,
          category TEXT NOT NULL
            CHECK (category = trim(category) AND length(category) BETWEEN 1 AND 50),
          bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 500),
          hourly_rate INTEGER CHECK (hourly_rate IS NULL OR hourly_rate BETWEEN 1 AND 100000),
          accept_bookings INTEGER NOT NULL DEFAULT 0
            CHECK (accept_bookings IN (0, 1)),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          FOREIGN KEY (identity_id, identity_type)
            REFERENCES profile_identities(id, identity_type) ON DELETE CASCADE,
          FOREIGN KEY (identity_id, user_id)
            REFERENCES profile_identities(id, account_id) ON DELETE CASCADE
        );

        CREATE TABLE sessions_identity_migration (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          active_identity_id INTEGER NOT NULL REFERENCES profile_identities(id),
          expires_at INTEGER NOT NULL
        );
        INSERT INTO sessions_identity_migration (id, user_id, active_identity_id, expires_at)
        SELECT s.id, s.user_id, i.id, s.expires_at
        FROM sessions s
        JOIN profile_identities i
          ON i.account_id = s.user_id AND i.identity_type = 'personal';
        DROP TABLE sessions;
        ALTER TABLE sessions_identity_migration RENAME TO sessions;

        CREATE TABLE posts_identity_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          identity_id INTEGER NOT NULL,
          identity_type TEXT NOT NULL CHECK (identity_type IN ('personal', 'creator')),
          photo_filename TEXT NOT NULL UNIQUE,
          caption TEXT NOT NULL DEFAULT '' CHECK (length(caption) <= 280),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          FOREIGN KEY (identity_id, identity_type)
            REFERENCES profile_identities(id, identity_type)
        );
        INSERT INTO posts_identity_migration (
          id, owner_id, identity_id, identity_type, photo_filename, caption, created_at
        )
        SELECT p.id, p.owner_id, i.id, 'personal', p.photo_filename, p.caption, p.created_at
        FROM posts p
        JOIN profile_identities i
          ON i.account_id = p.owner_id AND i.identity_type = 'personal';
        DROP TABLE posts;
        ALTER TABLE posts_identity_migration RENAME TO posts;

        CREATE TABLE post_likes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          actor_identity_id INTEGER NOT NULL,
          actor_identity_type TEXT NOT NULL CHECK (actor_identity_type IN ('personal', 'creator')),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          UNIQUE (post_id, actor_identity_id),
          FOREIGN KEY (actor_identity_id, actor_identity_type)
            REFERENCES profile_identities(id, identity_type)
        );

        CREATE TABLE post_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          actor_identity_id INTEGER NOT NULL,
          actor_identity_type TEXT NOT NULL CHECK (actor_identity_type IN ('personal', 'creator')),
          body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 1000),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          FOREIGN KEY (actor_identity_id, actor_identity_type)
            REFERENCES profile_identities(id, identity_type)
        );

        CREATE INDEX profile_identities_account_id_idx
          ON profile_identities(account_id);
        CREATE INDEX sessions_active_identity_id_idx
          ON sessions(active_identity_id);
        CREATE INDEX posts_identity_created_at_idx
          ON posts(identity_id, created_at DESC, id DESC);
        CREATE INDEX post_likes_post_id_idx ON post_likes(post_id);
        CREATE INDEX post_comments_post_id_idx
          ON post_comments(post_id, created_at DESC, id DESC);

        INSERT INTO schema_migrations (name)
        VALUES ('separate_creator_identity_v1');
      `);

      const violations = db.pragma('foreign_key_check');
      if (violations.length > 0) {
        throw new Error('Separate identity migration left invalid foreign-key references.');
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

ensureIdentityModelSchema();
ensureColumn(
  'profile_identities',
  'show_on_map',
  'INTEGER NOT NULL DEFAULT 0 CHECK (show_on_map IN (0, 1))',
);
ensureColumn('posts', 'preset', "TEXT NOT NULL DEFAULT ''");
db.exec(`
  UPDATE profile_identities
  SET show_on_map = 0
  WHERE identity_type = 'personal' AND show_on_map <> 0;

  CREATE TRIGGER IF NOT EXISTS personal_map_visibility_insert_guard
  BEFORE INSERT ON profile_identities
  WHEN NEW.identity_type = 'personal' AND NEW.show_on_map <> 0
  BEGIN
    SELECT RAISE(ABORT, 'Student map visibility is disabled');
  END;

  CREATE TRIGGER IF NOT EXISTS personal_map_visibility_update_guard
  BEFORE UPDATE OF show_on_map ON profile_identities
  WHEN NEW.identity_type = 'personal' AND NEW.show_on_map <> 0
  BEGIN
    SELECT RAISE(ABORT, 'Student map visibility is disabled');
  END;
`);

function ensureSettingsStageASchema() {
  const migrationName = 'settings_stage_a_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const userColumns = new Set(db.pragma('table_info(users)').map((column) => column.name));
  const creatorColumns = new Set(
    db.pragma('table_info(creator_profiles)').map((column) => column.name),
  );
  const settingsTables = new Set(db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table'
      AND name IN ('user_blocks', 'notification_preferences', 'face_match_consents')
  `).all().map((row) => row.name));
  if (applied &&
      userColumns.has('face_match_opt_in') &&
      creatorColumns.has('message_policy') &&
      settingsTables.has('user_blocks') &&
      settingsTables.has('notification_preferences') &&
      settingsTables.has('face_match_consents')) {
    return;
  }

  createDatabaseBackup('Settings Stage A migration');
  db.transaction(() => {
    if (!userColumns.has('face_match_opt_in')) {
      db.exec(`ALTER TABLE users ADD COLUMN face_match_opt_in INTEGER NOT NULL DEFAULT 0
        CHECK (face_match_opt_in IN (0, 1))`);
    }
    if (!creatorColumns.has('message_policy')) {
      db.exec(`ALTER TABLE creator_profiles ADD COLUMN message_policy TEXT NOT NULL
        DEFAULT 'everyone'
        CHECK (message_policy IN ('everyone', 'accepted_booking_clients', 'nobody'))`);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (blocker_id, blocked_id),
        CHECK (blocker_id <> blocked_id)
      );

      CREATE TABLE IF NOT EXISTS face_match_consents (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        consent_version TEXT NOT NULL,
        consented_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        revoked_at INTEGER,
        PRIMARY KEY (user_id, consent_version)
      );
      CREATE INDEX IF NOT EXISTS user_blocks_blocked_id_idx
        ON user_blocks(blocked_id, blocker_id);

      CREATE TABLE IF NOT EXISTS notification_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        messages INTEGER NOT NULL DEFAULT 1 CHECK (messages IN (0, 1)),
        bookings INTEGER NOT NULL DEFAULT 1 CHECK (bookings IN (0, 1)),
        likes INTEGER NOT NULL DEFAULT 0 CHECK (likes IN (0, 1)),
        comments INTEGER NOT NULL DEFAULT 0 CHECK (comments IN (0, 1))
      );
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Settings Stage A migration left invalid foreign-key references.');
  }
}

ensureSettingsStageASchema();

function ensureFriendshipsSchema() {
  const migrationName = 'personal_account_friendships_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const friendshipsExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'friendships'
  `).get();
  if (applied && friendshipsExists) return;

  createDatabaseBackup('friendships migration');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS friendships (
        user_low_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_high_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_low_id, user_high_id),
        CHECK (user_low_id < user_high_id),
        CHECK (requester_id = user_low_id OR requester_id = user_high_id)
      );
      CREATE INDEX IF NOT EXISTS friendships_high_low_idx
        ON friendships(user_high_id, user_low_id);
      CREATE INDEX IF NOT EXISTS friendships_requester_pending_idx
        ON friendships(requester_id, status, created_at);
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Friendships migration left invalid foreign-key references.');
  }
}

ensureFriendshipsSchema();

function ensureFriendsRadarSchema() {
  const migrationName = 'friends_radar_sharing_and_declines_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const identityColumns = new Set(
    db.pragma('table_info(profile_identities)').map((column) => column.name),
  );
  const declinedTableExists = db.prepare(`
    SELECT 1 FROM sqlite_master
    WHERE type = 'table' AND name = 'declined_friend_requests'
  `).get();
  if (applied && identityColumns.has('sharing_mode') &&
      identityColumns.has('sharing_expires_at') && declinedTableExists) return;

  createDatabaseBackup('Friends radar sharing migration');
  db.transaction(() => {
    if (!identityColumns.has('sharing_mode')) {
      db.exec(`
        ALTER TABLE profile_identities
        ADD COLUMN sharing_mode TEXT NOT NULL DEFAULT 'ghost'
          CHECK (sharing_mode IN ('ghost', 'friends'))
      `);
    }
    if (!identityColumns.has('sharing_expires_at')) {
      db.exec(`
        ALTER TABLE profile_identities
        ADD COLUMN sharing_expires_at INTEGER
          CHECK (sharing_expires_at IS NULL OR sharing_expires_at > 0)
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS declined_friend_requests (
        user_low_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_high_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        declined_at INTEGER NOT NULL,
        PRIMARY KEY (user_low_id, user_high_id),
        CHECK (user_low_id < user_high_id)
      );
      CREATE INDEX IF NOT EXISTS declined_friend_requests_declined_at_idx
        ON declined_friend_requests(declined_at);

      CREATE TRIGGER IF NOT EXISTS creator_identity_map_sharing_insert_guard
      BEFORE INSERT ON profile_identities
      WHEN NEW.identity_type = 'creator' AND
        (NEW.sharing_mode <> 'ghost' OR NEW.sharing_expires_at IS NOT NULL)
      BEGIN
        SELECT RAISE(ABORT, 'Creator identities cannot share as friends');
      END;

      CREATE TRIGGER IF NOT EXISTS creator_identity_map_sharing_update_guard
      BEFORE UPDATE OF sharing_mode, sharing_expires_at ON profile_identities
      WHEN NEW.identity_type = 'creator' AND
        (NEW.sharing_mode <> 'ghost' OR NEW.sharing_expires_at IS NOT NULL)
      BEGIN
        SELECT RAISE(ABORT, 'Creator identities cannot share as friends');
      END;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Friends radar migration left invalid foreign-key references.');
  }
}

ensureFriendsRadarSchema();

function ensurePersonalSharingExpiryMigration() {
  const migrationName = 'personal_sharing_requires_expiry_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('Personal sharing expiry migration');
  db.transaction(() => {
    db.prepare(`
      UPDATE profile_identities
      SET sharing_mode = 'ghost', sharing_expires_at = NULL
      WHERE sharing_mode = 'friends'
        AND (sharing_expires_at IS NULL OR sharing_expires_at <= ?)
    `).run(Date.now());

    db.exec(`
      CREATE TRIGGER IF NOT EXISTS personal_sharing_expiry_insert_guard
      BEFORE INSERT ON profile_identities
      WHEN NEW.sharing_mode = 'friends' AND
        (NEW.sharing_expires_at IS NULL OR NEW.sharing_expires_at <= 0)
      BEGIN
        SELECT RAISE(ABORT, 'Friends sharing requires an expiry');
      END;

      CREATE TRIGGER IF NOT EXISTS personal_sharing_expiry_update_guard
      BEFORE UPDATE OF sharing_mode, sharing_expires_at ON profile_identities
      WHEN NEW.sharing_mode = 'friends' AND
        (NEW.sharing_expires_at IS NULL OR NEW.sharing_expires_at <= 0)
      BEGIN
        SELECT RAISE(ABORT, 'Friends sharing requires an expiry');
      END;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Personal sharing expiry migration left invalid foreign-key references.');
  }
}

ensurePersonalSharingExpiryMigration();

function ensurePersonalSharingOptionalExpiryMigration() {
  const migrationName = 'personal_sharing_optional_expiry_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('Personal sharing optional expiry migration');
  db.transaction(() => {
    db.exec(`
      DROP TRIGGER IF EXISTS personal_sharing_expiry_insert_guard;
      DROP TRIGGER IF EXISTS personal_sharing_expiry_update_guard;

      CREATE TRIGGER personal_sharing_expiry_insert_guard
      BEFORE INSERT ON profile_identities
      WHEN NEW.sharing_expires_at IS NOT NULL AND NEW.sharing_expires_at <= 0
      BEGIN
        SELECT RAISE(ABORT, 'Friends sharing expiry must be in the future');
      END;

      CREATE TRIGGER personal_sharing_expiry_update_guard
      BEFORE UPDATE OF sharing_mode, sharing_expires_at ON profile_identities
      WHEN NEW.sharing_expires_at IS NOT NULL AND NEW.sharing_expires_at <= 0
      BEGIN
        SELECT RAISE(ABORT, 'Friends sharing expiry must be in the future');
      END;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();
}

ensurePersonalSharingOptionalExpiryMigration();

function ensurePersonalSharingFutureExpiryMigration() {
  const migrationName = 'personal_sharing_future_expiry_v2';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('Personal sharing future expiry migration');
  const hiddenRows = db.transaction(() => {
    const changed = db.prepare(`
      UPDATE profile_identities
      SET sharing_mode = 'ghost', sharing_expires_at = NULL
      WHERE sharing_mode = 'friends'
        AND (sharing_expires_at IS NULL OR sharing_expires_at <= ?)
    `).run(Date.now()).changes;

    db.exec(`
      DROP TRIGGER IF EXISTS personal_sharing_expiry_insert_guard;
      DROP TRIGGER IF EXISTS personal_sharing_expiry_update_guard;

      CREATE TRIGGER personal_sharing_expiry_insert_guard
      BEFORE INSERT ON profile_identities
      WHEN NEW.sharing_mode = 'friends' AND
        (NEW.sharing_expires_at IS NULL OR
          NEW.sharing_expires_at <= CAST(
            (julianday('now') - 2440587.5) * 86400000 AS INTEGER
          ))
      BEGIN
        SELECT RAISE(ABORT, 'Friends sharing requires a future expiry');
      END;

      CREATE TRIGGER personal_sharing_expiry_update_guard
      BEFORE UPDATE OF sharing_mode, sharing_expires_at ON profile_identities
      WHEN NEW.sharing_mode = 'friends' AND
        (NEW.sharing_expires_at IS NULL OR
          NEW.sharing_expires_at <= CAST(
            (julianday('now') - 2440587.5) * 86400000 AS INTEGER
          ))
      BEGIN
        SELECT RAISE(ABORT, 'Friends sharing requires a future expiry');
      END;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
    return changed;
  })();

  console.info(`[DB] Personal sharing expiry migration hid ${hiddenRows} profile(s).`);
}

ensurePersonalSharingFutureExpiryMigration();

function ensureFaceMatchConsentSchema() {
  const migrationName = 'face_match_consent_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const userColumns = new Set(
    db.pragma('table_info(users)').map((column) => column.name),
  );
  if (applied &&
      userColumns.has('face_match_consent_at') &&
      userColumns.has('face_reference_updated_at')) return;

  createDatabaseBackup('face match consent migration');
  db.transaction(() => {
    if (!userColumns.has('face_match_consent_at')) {
      db.exec('ALTER TABLE users ADD COLUMN face_match_consent_at INTEGER');
    }
    if (!userColumns.has('face_reference_updated_at')) {
      db.exec('ALTER TABLE users ADD COLUMN face_reference_updated_at INTEGER');
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Face match consent migration left invalid foreign-key references.');
  }
}

ensureFaceMatchConsentSchema();

// The last-change timestamp lives in its own column so deleting face data
// (which clears face_id and face_reference_updated_at) does not reset the
// 30-days-between-replacements window.
function ensureFaceReferenceChangeSchema() {
  const migrationName = 'face_reference_change_history_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const userColumns = new Set(
    db.pragma('table_info(users)').map((column) => column.name),
  );
  if (applied && userColumns.has('face_reference_last_changed_at')) return;

  createDatabaseBackup('face reference change history migration');
  db.transaction(() => {
    if (!userColumns.has('face_reference_last_changed_at')) {
      db.exec('ALTER TABLE users ADD COLUMN face_reference_last_changed_at INTEGER');
    }
    db.exec(`
      UPDATE users
      SET face_reference_last_changed_at = face_reference_updated_at
      WHERE face_id <> '' AND face_reference_updated_at IS NOT NULL
        AND face_reference_last_changed_at IS NULL;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Face reference change migration left invalid foreign-key references.');
  }
}

ensureFaceReferenceChangeSchema();

function ensureFaceMatchConsentVersionSchema() {
  const migrationName = 'face_match_consent_version_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const userColumns = new Set(
    db.pragma('table_info(users)').map((column) => column.name),
  );
  if (applied && userColumns.has('face_match_consent_version')) return;

  createDatabaseBackup('face match consent version migration');
  db.transaction(() => {
    if (!userColumns.has('face_match_consent_version')) {
      db.exec('ALTER TABLE users ADD COLUMN face_match_consent_version TEXT');
    }
    db.exec(`
      UPDATE users
      SET face_match_consent_version = 'legacy'
      WHERE face_match_opt_in = 1 AND face_match_consent_at IS NOT NULL
        AND face_match_consent_version IS NULL;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Face match consent version migration left invalid foreign-key references.');
  }
}

ensureFaceMatchConsentVersionSchema();

function ensureCreatorProfilePresentationSchema() {
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = 'creator_profile_details_v1'
  `).get();
  if (applied) return;

  const creatorColumns = new Set(
    db.pragma('table_info(creator_profiles)').map((column) => column.name),
  );
  const messagePolicyExpression = creatorColumns.has('message_policy')
    ? 'message_policy'
    : "'everyone'";
  backupDatabaseBeforeCreatorProfileMigration();
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE creator_profiles_details_migration (
          identity_id INTEGER PRIMARY KEY,
          identity_type TEXT NOT NULL DEFAULT 'creator'
            CHECK (identity_type = 'creator'),
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          business_name TEXT NOT NULL
            CHECK (business_name = trim(business_name) AND length(business_name) BETWEEN 2 AND 60),
          business_name_key TEXT NOT NULL UNIQUE,
          profile_photo TEXT NOT NULL,
          category TEXT NOT NULL
            CHECK (category = trim(category) AND length(category) BETWEEN 1 AND 50),
          bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 500),
          hourly_rate INTEGER
            CHECK (hourly_rate IS NULL OR hourly_rate BETWEEN 1 AND 10000000),
          accept_bookings INTEGER NOT NULL DEFAULT 0
            CHECK (accept_bookings IN (0, 1)),
          gear TEXT NOT NULL DEFAULT '[]'
            CHECK (length(gear) <= 512),
          message_policy TEXT NOT NULL DEFAULT 'everyone'
            CHECK (message_policy IN ('everyone', 'accepted_booking_clients', 'nobody')),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          FOREIGN KEY (identity_id, identity_type)
            REFERENCES profile_identities(id, identity_type) ON DELETE CASCADE,
          FOREIGN KEY (identity_id, user_id)
            REFERENCES profile_identities(id, account_id) ON DELETE CASCADE
        );

        INSERT INTO creator_profiles_details_migration (
          identity_id, identity_type, user_id, business_name, business_name_key,
          profile_photo, category, bio, hourly_rate, accept_bookings, gear,
          message_policy, created_at
        )
        SELECT
          identity_id, identity_type, user_id, business_name, business_name_key,
          profile_photo, category, bio,
          CASE WHEN hourly_rate IS NULL THEN NULL ELSE hourly_rate * 100 END,
          accept_bookings, '[]', ${messagePolicyExpression}, created_at
        FROM creator_profiles;

        DROP TABLE creator_profiles;
        ALTER TABLE creator_profiles_details_migration RENAME TO creator_profiles;
        INSERT INTO schema_migrations (name)
        VALUES ('creator_profile_details_v1');
      `);
    })();

    const violations = db.pragma('foreign_key_check');
    if (violations.length > 0) {
      throw new Error('Creator profile migration left invalid foreign-key references.');
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

ensureCreatorProfilePresentationSchema();

function ensureEmailVerificationTimestampSchema() {
  const migrationName = 'email_verification_timestamp_v1';
  const columnExists = db.prepare('PRAGMA table_info(users)').all()
    .some((column) => column.name === 'verified_at');
  const migrationApplied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (columnExists && migrationApplied) return;

  const backupPath = backupDatabaseBeforeEmailVerificationMigration();
  const collisions = db.prepare(`
    SELECT users.id
    FROM users
    JOIN (
      SELECT lower(trim(email)) AS normalized_email
      FROM users
      WHERE email IS NOT NULL AND trim(email) <> ''
      GROUP BY lower(trim(email))
      HAVING COUNT(*) > 1
    ) AS duplicate_emails
      ON lower(trim(users.email)) = duplicate_emails.normalized_email
    ORDER BY users.id
  `).all();
  if (collisions.length > 0) {
    const accountIds = collisions.map((row) => row.id).join(', ');
    console.error(
      `[DB] Email normalization migration stopped before changing data. ` +
      `Affected account IDs: ${accountIds}. Manually assign a distinct valid email ` +
      `to each account or merge/remove duplicate accounts, then rerun the migration. ` +
      `Pre-migration backup retained${backupPath ? ` at ${backupPath}` : ''}.`,
    );
    throw new Error('Email normalization migration stopped because normalized addresses collide.');
  }

  db.transaction(() => {
    if (!columnExists) db.exec('ALTER TABLE users ADD COLUMN verified_at TEXT');
    db.exec(`
      UPDATE users
      SET email = lower(trim(email)),
          email_verified = 0,
          verified_at = NULL
    `);
    db.prepare(`
      INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)
    `).run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Email verification timestamp migration left invalid foreign-key references.');
  }
}

ensureEmailVerificationTimestampSchema();
ensureColumn('users', 'age_confirmed_at', 'INTEGER');
ensureColumn(
  'users',
  'password_auth_enabled',
  'INTEGER NOT NULL DEFAULT 1 CHECK (password_auth_enabled IN (0, 1))',
);
ensureColumn('users', 'google_subject', 'TEXT');
ensureColumn('users', 'privacy_policy_accepted_at', 'INTEGER');
ensureColumn('users', 'privacy_policy_version', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'terms_accepted_at', 'INTEGER');
ensureColumn('users', 'terms_version', "TEXT NOT NULL DEFAULT ''");
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS users_google_subject_unique_idx
  ON users(google_subject)
  WHERE google_subject IS NOT NULL
`);

function ensurePendingRegistrationSchema() {
  const migrationName = 'pending_registration_v2';
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master
    WHERE type = 'table' AND name = 'pending_registrations'
  `).get();
  const migrationApplied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const hasExistingEmailFlag = tableExists && db.pragma('table_info(pending_registrations)')
    .some((column) => column.name === 'existing_email');
  if (tableExists && migrationApplied && hasExistingEmailFlag) return;

  backupDatabaseBeforeEmailVerificationMigration();
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pending_registrations (
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        spot TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        flow_token_hash TEXT NOT NULL UNIQUE,
        existing_email INTEGER NOT NULL DEFAULT 0 CHECK (existing_email IN (0, 1)),
        age_confirmed_at INTEGER NOT NULL DEFAULT 0,
        privacy_policy_accepted_at INTEGER NOT NULL DEFAULT 0,
        privacy_policy_version TEXT NOT NULL DEFAULT '',
        code_hash TEXT,
        salt TEXT,
        code_expires_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
        last_sent_at INTEGER,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pending_registrations_expires_at_idx
        ON pending_registrations(expires_at);
    `);
    if (tableExists && !hasExistingEmailFlag) {
      db.exec(`
        ALTER TABLE pending_registrations
        ADD COLUMN existing_email INTEGER NOT NULL DEFAULT 0
        CHECK (existing_email IN (0, 1))
      `);
    }
    db.prepare(`
      INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)
    `).run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Pending-registration migration left invalid foreign-key references.');
  }
}

ensurePendingRegistrationSchema();
ensureColumn(
  'pending_registrations',
  'age_confirmed_at',
  'INTEGER NOT NULL DEFAULT 0',
);
ensureColumn('pending_registrations', 'spot', "TEXT NOT NULL DEFAULT ''");
ensureColumn(
  'pending_registrations',
  'privacy_policy_accepted_at',
  'INTEGER NOT NULL DEFAULT 0',
);
ensureColumn(
  'pending_registrations',
  'privacy_policy_version',
  "TEXT NOT NULL DEFAULT ''",
);
ensureColumn(
  'pending_registrations',
  'terms_accepted_at',
  'INTEGER NOT NULL DEFAULT 0',
);
ensureColumn(
  'pending_registrations',
  'terms_version',
  "TEXT NOT NULL DEFAULT ''",
);

function ensureCreatorLocationControlSchema() {
  const migrationName = 'creator_location_control_v1';
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'creator_location_controls'
  `).get();
  const migrationApplied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (tableExists && migrationApplied) return;

  backupDatabaseBeforeCreatorProfileMigration();
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS creator_location_controls (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        require_availability_toggle INTEGER NOT NULL DEFAULT 0
          CHECK (require_availability_toggle IN (0, 1))
      )
    `);
    db.prepare(`
      INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)
    `).run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Creator location-control migration left invalid foreign-key references.');
  }
}

ensureCreatorLocationControlSchema();

function ensureModerationSchema() {
  const migrationName = 'admin_moderation_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  backupDatabaseBeforeModerationMigration();
  const postColumns = new Set(db.pragma('table_info(posts)').map((column) => column.name));
  db.transaction(() => {
    if (!postColumns.has('removed_at')) {
      db.exec('ALTER TABLE posts ADD COLUMN removed_at INTEGER');
    }
    if (!postColumns.has('removed_reason')) {
      db.exec('ALTER TABLE posts ADD COLUMN removed_reason TEXT');
    }
    if (!postColumns.has('removed_file_purged_at')) {
      db.exec('ALTER TABLE posts ADD COLUMN removed_file_purged_at INTEGER');
    }
    db.exec(`
      CREATE TABLE user_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reporter_id INTEGER NOT NULL,
        reporter_display_name TEXT NOT NULL,
        target_type TEXT NOT NULL
          CHECK (target_type IN ('profile', 'post', 'message')),
        target_id TEXT NOT NULL,
        target_user_id INTEGER NOT NULL,
        target_display_name TEXT NOT NULL,
        reason TEXT NOT NULL
          CHECK (reason IN (
            'harassment', 'impersonation', 'unsafe meeting',
            'inappropriate content', 'spam', 'other'
          )),
        note TEXT,
        status TEXT NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'dismissed', 'actioned', 'escalated')),
        snapshot_json TEXT,
        evidence_path TEXT,
        created_at INTEGER NOT NULL,
        handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        handled_at INTEGER,
        resolution_note TEXT,
        resolved_at INTEGER,
        snapshot_expires_at INTEGER,
        snapshot_purged_at INTEGER
      );

      CREATE UNIQUE INDEX user_reports_reporter_target_unique_idx
        ON user_reports(reporter_id, target_type, target_id);
      CREATE INDEX user_reports_queue_idx
        ON user_reports(status, created_at DESC, id DESC);
      CREATE INDEX user_reports_target_user_idx
        ON user_reports(target_user_id, created_at DESC);

      CREATE TABLE moderation_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        report_id INTEGER REFERENCES user_reports(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX moderation_audit_log_created_at_idx
        ON moderation_audit_log(created_at DESC, id DESC);

      CREATE TABLE account_suspensions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        suspended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reason TEXT NOT NULL,
        suspended_at INTEGER NOT NULL,
        ends_at INTEGER,
        status TEXT NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'unsuspended', 'expired')),
        unsuspended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        unsuspended_at INTEGER
      );
      CREATE UNIQUE INDEX account_suspensions_one_active_idx
        ON account_suspensions(user_id) WHERE status = 'active';
      CREATE INDEX account_suspensions_user_history_idx
        ON account_suspensions(user_id, suspended_at DESC);

      INSERT INTO schema_migrations (name) VALUES ('admin_moderation_v1');
    `);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Moderation migration left invalid foreign-key references.');
  }
}

ensureModerationSchema();

function ensureModerationFileRetentionSchema() {
  const migrationName = 'moderation_file_retention_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  backupDatabaseBeforeModerationFileMigration();
  const reportColumns = new Set(db.pragma('table_info(user_reports)').map((column) => column.name));
  db.transaction(() => {
    if (!reportColumns.has('removed_file_path')) {
      db.exec('ALTER TABLE user_reports ADD COLUMN removed_file_path TEXT');
    }
    db.prepare(`
      INSERT INTO schema_migrations (name) VALUES (?)
    `).run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Moderation file-retention migration left invalid foreign-key references.');
  }
}

ensureModerationFileRetentionSchema();

function ensureModerationSnapshotRetentionSchema() {
  const migrationName = 'moderation_snapshot_retention_v2';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('moderation snapshot retention migration');
  db.transaction(() => {
    db.exec(`
      UPDATE user_reports
      SET snapshot_expires_at = CASE
        WHEN status = 'dismissed'
          THEN COALESCE(resolved_at, handled_at, created_at) + 2592000000
        WHEN status = 'actioned'
          THEN COALESCE(resolved_at, handled_at, created_at) + 7776000000
        ELSE created_at + 31536000000
      END
      WHERE snapshot_json IS NOT NULL
        AND status IN ('open', 'escalated', 'dismissed', 'actioned');
    `);
    db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Moderation snapshot-retention migration left invalid foreign-key references.');
  }
}

ensureModerationSnapshotRetentionSchema();

function ensureCommentReportingSchema() {
  const migrationName = 'comment_reporting_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('comment reporting migration');
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE user_reports_comment_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reporter_id INTEGER NOT NULL,
          reporter_display_name TEXT NOT NULL,
          target_type TEXT NOT NULL
            CHECK (target_type IN ('profile', 'post', 'message', 'comment')),
          target_id TEXT NOT NULL,
          target_user_id INTEGER NOT NULL,
          target_display_name TEXT NOT NULL,
          reason TEXT NOT NULL
            CHECK (reason IN (
              'harassment', 'impersonation', 'unsafe meeting',
              'inappropriate content', 'spam', 'other'
            )),
          note TEXT,
          status TEXT NOT NULL DEFAULT 'open'
            CHECK (status IN ('open', 'dismissed', 'actioned', 'escalated')),
          snapshot_json TEXT,
          evidence_path TEXT,
          created_at INTEGER NOT NULL,
          handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          handled_at INTEGER,
          resolution_note TEXT,
          resolved_at INTEGER,
          snapshot_expires_at INTEGER,
          snapshot_purged_at INTEGER,
          removed_file_path TEXT
        );
        INSERT INTO user_reports_comment_migration (
          id, reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, note, status,
          snapshot_json, evidence_path, created_at, handled_by, handled_at,
          resolution_note, resolved_at, snapshot_expires_at,
          snapshot_purged_at, removed_file_path
        )
        SELECT
          id, reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, note, status,
          snapshot_json, evidence_path, created_at, handled_by, handled_at,
          resolution_note, resolved_at, snapshot_expires_at,
          snapshot_purged_at, removed_file_path
        FROM user_reports;

        CREATE TABLE moderation_audit_log_comment_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          report_id INTEGER REFERENCES user_reports_comment_migration(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        INSERT INTO moderation_audit_log_comment_migration (
          id, admin_id, report_id, action, target_type, target_id, reason, created_at
        )
        SELECT id, admin_id, report_id, action, target_type, target_id, reason, created_at
        FROM moderation_audit_log;

        DROP TABLE moderation_audit_log;
        DROP TABLE user_reports;
        ALTER TABLE user_reports_comment_migration RENAME TO user_reports;
        ALTER TABLE moderation_audit_log_comment_migration RENAME TO moderation_audit_log;

        CREATE UNIQUE INDEX user_reports_reporter_target_unique_idx
          ON user_reports(reporter_id, target_type, target_id);
        CREATE INDEX user_reports_queue_idx
          ON user_reports(status, created_at DESC, id DESC);
        CREATE INDEX user_reports_target_user_idx
          ON user_reports(target_user_id, created_at DESC);
        CREATE INDEX moderation_audit_log_created_at_idx
          ON moderation_audit_log(created_at DESC, id DESC);
        INSERT INTO schema_migrations (name) VALUES ('comment_reporting_v1');
      `);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Comment-report migration left invalid foreign-key references.');
  }
}

ensureCommentReportingSchema();

function ensurePhotoReportingSchema() {
  const migrationName = 'photo_reporting_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('photo reporting migration');
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE user_reports_photo_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reporter_id INTEGER NOT NULL,
          reporter_display_name TEXT NOT NULL,
          target_type TEXT NOT NULL
            CHECK (target_type IN ('profile', 'post', 'message', 'comment', 'photo')),
          target_id TEXT NOT NULL,
          target_user_id INTEGER NOT NULL,
          target_display_name TEXT NOT NULL,
          reason TEXT NOT NULL
            CHECK (reason IN (
              'harassment', 'impersonation', 'unsafe meeting',
              'inappropriate content', 'spam', 'other'
            )),
          note TEXT,
          status TEXT NOT NULL DEFAULT 'open'
            CHECK (status IN ('open', 'dismissed', 'actioned', 'escalated')),
          snapshot_json TEXT,
          evidence_path TEXT,
          created_at INTEGER NOT NULL,
          handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          handled_at INTEGER,
          resolution_note TEXT,
          resolved_at INTEGER,
          snapshot_expires_at INTEGER,
          snapshot_purged_at INTEGER,
          removed_file_path TEXT
        );
        INSERT INTO user_reports_photo_migration (
          id, reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, note, status,
          snapshot_json, evidence_path, created_at, handled_by, handled_at,
          resolution_note, resolved_at, snapshot_expires_at,
          snapshot_purged_at, removed_file_path
        )
        SELECT
          id, reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, note, status,
          snapshot_json, evidence_path, created_at, handled_by, handled_at,
          resolution_note, resolved_at, snapshot_expires_at,
          snapshot_purged_at, removed_file_path
        FROM user_reports;

        CREATE TABLE moderation_audit_log_photo_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          report_id INTEGER REFERENCES user_reports_photo_migration(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        INSERT INTO moderation_audit_log_photo_migration (
          id, admin_id, report_id, action, target_type, target_id, reason, created_at
        )
        SELECT id, admin_id, report_id, action, target_type, target_id, reason, created_at
        FROM moderation_audit_log;

        DROP TABLE moderation_audit_log;
        DROP TABLE user_reports;
        ALTER TABLE user_reports_photo_migration RENAME TO user_reports;
        ALTER TABLE moderation_audit_log_photo_migration RENAME TO moderation_audit_log;

        CREATE UNIQUE INDEX user_reports_reporter_target_unique_idx
          ON user_reports(reporter_id, target_type, target_id);
        CREATE INDEX user_reports_queue_idx
          ON user_reports(status, created_at DESC, id DESC);
        CREATE INDEX user_reports_target_user_idx
          ON user_reports(target_user_id, created_at DESC);
        CREATE INDEX moderation_audit_log_created_at_idx
          ON moderation_audit_log(created_at DESC, id DESC);
        INSERT INTO schema_migrations (name) VALUES ('photo_reporting_v1');
      `);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Photo-report migration left invalid foreign-key references.');
  }
}

ensurePhotoReportingSchema();

function ensureCreatorDriveSchema() {
  const migrationName = 'creator_drive_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('Creator Drive migration');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE creator_drive_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        identity_id INTEGER NOT NULL,
        file_name TEXT NOT NULL,
        folder TEXT NOT NULL DEFAULT 'root',
        exif_stripped_at INTEGER,
        face_match_eligible INTEGER NOT NULL DEFAULT 0,
        published_at INTEGER,
        amount_minor INTEGER NOT NULL DEFAULT 0,
        platform_fee_minor INTEGER NOT NULL DEFAULT 0,
        creator_net_minor INTEGER NOT NULL DEFAULT 0,
        payment_status TEXT NOT NULL DEFAULT 'pending',
        payment_reference TEXT UNIQUE,
        created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE INDEX creator_drive_owner_idx ON creator_drive_items(owner_id, created_at DESC);
      CREATE INDEX creator_drive_identity_idx ON creator_drive_items(identity_id, created_at DESC);
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();
}

if (DRIVE_ENABLED) {
  ensureCreatorDriveSchema();
}

function ensureMessagingGallerySchema() {
  const migrationName = 'messaging_gallery_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('messaging and gallery persistence migration');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        from_identity_id INTEGER REFERENCES profile_identities(id) ON DELETE SET NULL,
        sender_name TEXT NOT NULL,
        to_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        to_identity_id INTEGER REFERENCES profile_identities(id) ON DELETE SET NULL,
        recipient_name TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        image_url TEXT,
        ai_match INTEGER NOT NULL DEFAULT 0 CHECK (ai_match IN (0, 1)),
        reply_to_id INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX messages_from_time_idx
        ON messages(from_user_id, created_at, id);
      CREATE INDEX messages_to_time_idx
        ON messages(to_user_id, created_at, id);
      CREATE INDEX messages_match_recipient_idx
        ON messages(to_user_id, ai_match, created_at, id);
      CREATE INDEX messages_image_url_idx
        ON messages(image_url) WHERE image_url IS NOT NULL;
      CREATE INDEX messages_from_conversation_idx
        ON messages(from_user_id, to_user_id, created_at, id);
      CREATE INDEX messages_to_conversation_idx
        ON messages(to_user_id, from_user_id, created_at, id);

      CREATE TABLE creator_photos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name TEXT NOT NULL UNIQUE,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        identity_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        unlockedBy TEXT NOT NULL DEFAULT '[]',
        FOREIGN KEY (identity_id, owner_id)
          REFERENCES profile_identities(id, account_id) ON DELETE CASCADE
      );
      CREATE INDEX creator_photos_owner_time_idx
        ON creator_photos(owner_id, created_at, id);
      CREATE INDEX creator_photos_identity_time_idx
        ON creator_photos(identity_id, created_at, id);

      CREATE TABLE chat_uploads (
        file_name TEXT PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX chat_uploads_owner_time_idx
        ON chat_uploads(owner_id, created_at, file_name);

      INSERT INTO schema_migrations (name) VALUES ('messaging_gallery_v1');
    `);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Messaging/gallery migration left invalid foreign-key references.');
  }
}

ensureMessagingGallerySchema();

function ensureMessageReplyColumn() {
  const columns = db.pragma('table_info(messages)').map((column) => column.name);
  if (!columns.includes('reply_to_id')) {
    db.exec('ALTER TABLE messages ADD COLUMN reply_to_id INTEGER');
  }
}
ensureMessageReplyColumn();
ensureColumn('messages', 'reactions_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('messages', 'deleted_for_json', "TEXT NOT NULL DEFAULT '[]'");

function ensureCommunityEventsSchema() {
  const migrationName = 'community_events_polls_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (applied) return;

  createDatabaseBackup('community events and polls migration');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE campus_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        identity_id INTEGER NOT NULL,
        identity_type TEXT NOT NULL CHECK (identity_type IN ('personal', 'creator')),
        title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
        details TEXT NOT NULL DEFAULT '' CHECK (length(details) <= 1000),
        starts_at INTEGER NOT NULL,
        venue TEXT NOT NULL CHECK (length(trim(venue)) BETWEEN 1 AND 160),
        created_at INTEGER NOT NULL,
        FOREIGN KEY (identity_id, identity_type)
          REFERENCES profile_identities(id, identity_type) ON DELETE CASCADE
      );
      CREATE INDEX campus_events_created_idx
        ON campus_events(created_at DESC, id DESC);
      CREATE INDEX campus_events_owner_idx
        ON campus_events(owner_id, created_at DESC);

      CREATE TABLE campus_event_rsvps (
        event_id INTEGER NOT NULL REFERENCES campus_events(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (event_id, account_id)
      );
      CREATE INDEX campus_event_rsvps_account_idx
        ON campus_event_rsvps(account_id, event_id);

      CREATE TABLE feed_polls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        identity_id INTEGER NOT NULL,
        identity_type TEXT NOT NULL CHECK (identity_type IN ('personal', 'creator')),
        question TEXT NOT NULL CHECK (length(trim(question)) BETWEEN 1 AND 280),
        closes_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (identity_id, identity_type)
          REFERENCES profile_identities(id, identity_type) ON DELETE CASCADE
      );
      CREATE INDEX feed_polls_created_idx
        ON feed_polls(created_at DESC, id DESC);
      CREATE INDEX feed_polls_owner_idx ON feed_polls(owner_id, created_at DESC);

      CREATE TABLE feed_poll_options (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        poll_id INTEGER NOT NULL REFERENCES feed_polls(id) ON DELETE CASCADE,
        label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 100),
        position INTEGER NOT NULL CHECK (position >= 0),
        UNIQUE (poll_id, position),
        UNIQUE (poll_id, label COLLATE NOCASE),
        UNIQUE (id, poll_id)
      );

      CREATE TABLE feed_poll_votes (
        poll_id INTEGER NOT NULL REFERENCES feed_polls(id) ON DELETE CASCADE,
        option_id INTEGER NOT NULL,
        account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (poll_id, account_id),
        FOREIGN KEY (option_id, poll_id)
          REFERENCES feed_poll_options(id, poll_id) ON DELETE CASCADE
      );
      CREATE INDEX feed_poll_votes_option_idx
        ON feed_poll_votes(poll_id, option_id);

      INSERT INTO schema_migrations (name) VALUES ('community_events_polls_v1');
    `);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Community events migration left invalid foreign-key references.');
  }
}

ensureCommunityEventsSchema();

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique_idx
    ON users(email COLLATE NOCASE);

  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_export_grants (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_verification_codes (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    last_sent_at INTEGER NOT NULL
  );
`);

function ensureGoogleAuthStateSchema() {
  const columns = db.pragma('table_info(google_auth_states)');
  const schema = db.prepare(`
    SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'google_auth_states'
  `).get()?.sql || '';
  if (columns.some((column) => column.name === 'browser_hash') &&
      schema.includes("'unlink'") &&
      schema.includes("'delete'") &&
      schema.includes("'export'") &&
      schema.includes("'set-password'")) {
    return;
  }

  db.transaction(() => {
    db.exec(`
      DROP TABLE google_auth_states;
      CREATE TABLE google_auth_states (
        state_hash TEXT PRIMARY KEY,
        browser_hash TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK (purpose IN ('login', 'link', 'unlink', 'delete', 'export', 'set-password')),
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        CHECK (
          (purpose = 'login' AND user_id IS NULL) OR
          (purpose IN ('link', 'unlink', 'delete', 'export', 'set-password') AND user_id IS NOT NULL)
        )
      );
    `);
  })();
}

ensureGoogleAuthStateSchema();

function ensureCreatorTimedAvailabilitySchema() {
  const migrationName = 'creator_timed_availability_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const creatorColumns = new Set(
    db.pragma('table_info(creator_profiles)').map((column) => column.name),
  );
  const creatorTriggers = new Set(db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'trigger'
      AND name IN (
        'creator_availability_expiry_insert_guard',
        'creator_availability_expiry_update_guard'
      )
  `).all().map((row) => row.name));
  if (applied &&
      creatorColumns.has('available') &&
      creatorColumns.has('available_until') &&
      creatorTriggers.has('creator_availability_expiry_insert_guard') &&
      creatorTriggers.has('creator_availability_expiry_update_guard')) {
    return;
  }

  createDatabaseBackup('Creator timed availability migration');
  const hiddenRows = db.transaction(() => {
    if (!creatorColumns.has('available')) {
      db.exec(`ALTER TABLE creator_profiles ADD COLUMN available INTEGER NOT NULL
        DEFAULT 0 CHECK (available IN (0, 1))`);
    }
    if (!creatorColumns.has('available_until')) {
      db.exec('ALTER TABLE creator_profiles ADD COLUMN available_until INTEGER');
    }
    const changed = db.prepare(`
      UPDATE creator_profiles
      SET available = 0, available_until = NULL
      WHERE available = 1
        AND (available_until IS NULL OR available_until <= ?)
    `).run(Date.now()).changes;

    db.exec(`
      DROP TRIGGER IF EXISTS creator_availability_expiry_insert_guard;
      DROP TRIGGER IF EXISTS creator_availability_expiry_update_guard;

      CREATE TRIGGER creator_availability_expiry_insert_guard
      BEFORE INSERT ON creator_profiles
      WHEN NEW.available = 1 AND
        (NEW.available_until IS NULL OR NEW.available_until <= CAST(
          (julianday('now') - 2440587.5) * 86400000 AS INTEGER
        ))
      BEGIN
        SELECT RAISE(ABORT, 'Creator availability requires a future expiry');
      END;

      CREATE TRIGGER creator_availability_expiry_update_guard
      BEFORE UPDATE OF available, available_until ON creator_profiles
      WHEN NEW.available = 1 AND
        (NEW.available_until IS NULL OR NEW.available_until <= CAST(
          (julianday('now') - 2440587.5) * 86400000 AS INTEGER
        ))
      BEGIN
        SELECT RAISE(ABORT, 'Creator availability requires a future expiry');
      END;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
    return changed;
  })();

  console.info(`[DB] Creator timed availability migration hid ${hiddenRows} profile(s).`);
}

ensureCreatorTimedAvailabilitySchema();

function ensureCommentThreadsSchema() {
  const migrationName = 'comment_threads_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const commentColumns = new Set(
    db.pragma('table_info(post_comments)').map((column) => column.name),
  );
  const likeTableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'post_comment_likes'
  `).get();
  if (applied && commentColumns.has('parent_comment_id') &&
      commentColumns.has('pinned_at') && likeTableExists) {
    return;
  }

  createDatabaseBackup('Comment threads migration');
  db.transaction(() => {
    if (!commentColumns.has('parent_comment_id')) {
      db.exec(`
        ALTER TABLE post_comments
        ADD COLUMN parent_comment_id INTEGER
          REFERENCES post_comments(id) ON DELETE CASCADE
      `);
    }
    if (!commentColumns.has('pinned_at')) {
      db.exec('ALTER TABLE post_comments ADD COLUMN pinned_at INTEGER');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS post_comment_likes (
        comment_id INTEGER NOT NULL REFERENCES post_comments(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (comment_id, account_id)
      );
      CREATE INDEX IF NOT EXISTS post_comments_parent_idx
        ON post_comments(parent_comment_id, created_at, id);
      CREATE UNIQUE INDEX IF NOT EXISTS post_comments_one_pinned_idx
        ON post_comments(post_id) WHERE pinned_at IS NOT NULL;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Comment threads migration left invalid foreign-key references.');
  }
}

ensureCommentThreadsSchema();

function ensurePairingSchema() {
  const migrationName = 'pairing_tokens_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const postColumns = new Set(
    db.pragma('table_info(posts)').map((column) => column.name),
  );
  const pairingTableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pairing_tokens'
  `).get();
  if (applied && postColumns.has('visibility') && pairingTableExists) {
    return;
  }

  createDatabaseBackup('Pairing tokens migration');
  db.transaction(() => {
    if (!postColumns.has('visibility')) {
      db.exec(`
        ALTER TABLE posts
        ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'
          CHECK (visibility IN ('public', 'paired'))
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS pairing_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        creator_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        student_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        code_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        claimed_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS pairing_tokens_creator_idx
        ON pairing_tokens(creator_user_id, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS pairing_tokens_one_pending_idx
        ON pairing_tokens(creator_user_id)
        WHERE claimed_at IS NULL AND revoked_at IS NULL;
      CREATE INDEX IF NOT EXISTS pairing_tokens_code_idx
        ON pairing_tokens(code_hash);
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Pairing tokens migration left invalid foreign-key references.');
  }
}

ensurePairingSchema();

function ensurePairingBookingSchema() {
  const migrationName = 'pairing_booking_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const pairingColumns = new Set(
    db.pragma('table_info(pairing_tokens)').map((column) => column.name),
  );
  if (applied && pairingColumns.has('booking_id')) {
    return;
  }

  createDatabaseBackup('Pairing booking migration');
  db.transaction(() => {
    if (!pairingColumns.has('booking_id')) {
      db.exec('ALTER TABLE pairing_tokens ADD COLUMN booking_id INTEGER');
    }
    db.exec(`
      DROP INDEX IF EXISTS pairing_tokens_one_pending_idx;
      CREATE UNIQUE INDEX IF NOT EXISTS pairing_tokens_one_pending_manual_idx
        ON pairing_tokens(creator_user_id)
        WHERE booking_id IS NULL AND claimed_at IS NULL AND revoked_at IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS pairing_tokens_one_pending_booking_idx
        ON pairing_tokens(booking_id)
        WHERE booking_id IS NOT NULL AND claimed_at IS NULL AND revoked_at IS NULL;
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Pairing booking migration left invalid foreign-key references.');
  }
}

ensurePairingBookingSchema();

function ensureBookingPaymentSchema() {
  const migrationName = 'booking_payment_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const bookingColumns = new Set(
    db.pragma('table_info(bookings)').map((column) => column.name),
  );
  if (applied && bookingColumns.has('payment_status') && bookingColumns.has('paid_at')) {
    return;
  }

  createDatabaseBackup('Booking payment migration');
  db.transaction(() => {
    if (!bookingColumns.has('payment_status')) {
      db.exec(`
        ALTER TABLE bookings
        ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid'
          CHECK (payment_status IN ('unpaid', 'paid'))
      `);
    }
    if (!bookingColumns.has('paid_at')) {
      db.exec('ALTER TABLE bookings ADD COLUMN paid_at INTEGER');
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Booking payment migration left invalid foreign-key references.');
  }
}

if (PAYMENTS_ENABLED) {
  ensureBookingPaymentSchema();
}

function ensurePeopleYouMayKnowPrefsSchema() {
  const migrationName = 'people_you_may_know_prefs_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const userColumns = new Set(
    db.pragma('table_info(users)').map((column) => column.name),
  );
  if (applied && userColumns.has('hide_pymk') && userColumns.has('suggest_me')) {
    return;
  }

  createDatabaseBackup('People you may know prefs migration');
  db.transaction(() => {
    if (!userColumns.has('hide_pymk')) {
      db.exec('ALTER TABLE users ADD COLUMN hide_pymk INTEGER NOT NULL DEFAULT 1');
    }
    if (!userColumns.has('suggest_me')) {
      db.exec('ALTER TABLE users ADD COLUMN suggest_me INTEGER NOT NULL DEFAULT 0');
    }
    // Backfill existing rows to privacy-safe defaults
    db.exec('UPDATE users SET hide_pymk = 1 WHERE hide_pymk IS NULL OR hide_pymk = 0');
    db.exec('UPDATE users SET suggest_me = 0 WHERE suggest_me IS NULL OR suggest_me != 0');
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('People you may know prefs migration left invalid foreign-key references.');
  }
}

ensurePeopleYouMayKnowPrefsSchema();

// Mutual-friends-only People you may know:
// - existing accounts are opted OUT of both settings and asked once (so they
//   see the one-time prompt), without touching data anywhere else
// - "Not interested" pairs and daily/reroll state live in dedicated tables
function ensurePeopleYouMayKnowMutualOnlySchema() {
  const migrationName = 'people_you_may_know_mutual_only_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const userColumns = new Set(
    db.pragma('table_info(users)').map((column) => column.name),
  );
  const tableNames = new Set(
    db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table'
        AND name IN (
          'pymk_hidden_interests',
          'pymk_daily_cards',
          'pymk_daily_state'
        )
    `).all().map((row) => row.name),
  );
  const schemaReady = userColumns.has('hide_pymk') &&
    userColumns.has('suggest_me') &&
    userColumns.has('pymk_prompt_answered') &&
    tableNames.has('pymk_hidden_interests') &&
    tableNames.has('pymk_daily_cards') &&
    tableNames.has('pymk_daily_state');
  if (applied && schemaReady) return;

  createDatabaseBackup('People you may know mutual-only migration');
  db.transaction(() => {
    const addingPromptState = !userColumns.has('pymk_prompt_answered');
    if (!userColumns.has('hide_pymk')) {
      db.exec('ALTER TABLE users ADD COLUMN hide_pymk INTEGER NOT NULL DEFAULT 1');
    }
    if (!userColumns.has('suggest_me')) {
      db.exec('ALTER TABLE users ADD COLUMN suggest_me INTEGER NOT NULL DEFAULT 0');
    }
    if (addingPromptState) {
      db.exec(`
        ALTER TABLE users
        ADD COLUMN pymk_prompt_answered INTEGER NOT NULL DEFAULT 0
          CHECK (pymk_prompt_answered IN (0, 1))
      `);
      // Force both opt-in settings OFF for existing accounts and mark the
      // one-time prompt unanswered so every existing account gets it once.
      // Only do this when adding the prompt column, so a retried partial
      // migration never resets accounts that already answered the prompt.
      db.exec(`
        UPDATE users
        SET hide_pymk = 1, suggest_me = 0, pymk_prompt_answered = 0
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS pymk_hidden_interests (
        viewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        candidate_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_user_id, candidate_user_id),
        CHECK (viewer_user_id <> candidate_user_id)
      );
      CREATE INDEX IF NOT EXISTS pymk_hidden_interests_candidate_idx
        ON pymk_hidden_interests(candidate_user_id, viewer_user_id);

      CREATE TABLE IF NOT EXISTS pymk_daily_state (
        viewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        state_date TEXT NOT NULL,
        reroll_used INTEGER NOT NULL DEFAULT 0
          CHECK (reroll_used IN (0, 1)),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_user_id, state_date)
      );

      CREATE TABLE IF NOT EXISTS pymk_daily_cards (
        viewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        served_date TEXT NOT NULL,
        candidate_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_user_id, served_date, candidate_user_id),
        CHECK (viewer_user_id <> candidate_user_id)
      );
      CREATE INDEX IF NOT EXISTS pymk_daily_cards_active_idx
        ON pymk_daily_cards(viewer_user_id, served_date, active, position);
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('People you may know mutual-only migration left invalid foreign-key references.');
  }
}

ensurePeopleYouMayKnowMutualOnlySchema();

function ensureSavedCreatorsSchema() {
  const migrationName = 'saved_creators_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saved_creators'
  `).get();
  if (applied && tableExists) {
    return;
  }

  createDatabaseBackup('Saved creators migration');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS saved_creators (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        creator_identity_id INTEGER NOT NULL REFERENCES profile_identities(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, creator_identity_id)
      );
      CREATE INDEX IF NOT EXISTS saved_creators_creator_idx
        ON saved_creators(creator_identity_id);
    `);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Saved creators migration left invalid foreign-key references.');
  }
}

ensureSavedCreatorsSchema();

function ensureFeatureFlagsSchema() {
  const migrationName = 'feature_flags_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feature_flags'
  `).get();
  if (!applied || !tableExists) {
    createDatabaseBackup('Feature flags migration');
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS feature_flags (
          name TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER,
          updated_by INTEGER
        );
      `);
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run(migrationName);
    })();
  }

  // Seed the default flags idempotently.
  const now = Date.now();

  // Off by default for all feature flags.
  const seedOff = db.prepare(`
    INSERT OR IGNORE INTO feature_flags (name, enabled, updated_at, updated_by)
    VALUES (?, 0, ?, NULL)
  `);

  db.transaction(() => {
    seedOff.run('faceMatchEnabled', now);
    seedOff.run('paywallUnlocksEnabled', now);
    seedOff.run('paymentsEnabled', now);
    seedOff.run('fellowCreatorsEnabled', now);
    seedOff.run('driveEnabled', now);
  })();
}

if (FEATURE_FLAGS_SCHEMA_ENABLED) {
  ensureFeatureFlagsSchema();
}

function ensureFaceMatchDefaultOffSchema() {
  const migrationName = 'face_match_default_off_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feature_flags'
  `).get();
  if (applied && tableExists) return;

  createDatabaseBackup('Face match default-off migration');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS feature_flags (
        name TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER,
        updated_by INTEGER
      );
    `);
    db.prepare(`
      INSERT INTO feature_flags (name, enabled, updated_at, updated_by)
      VALUES ('faceMatchEnabled', 0, ?, NULL)
      ON CONFLICT(name) DO UPDATE SET enabled = 0, updated_at = excluded.updated_at
    `).run(Date.now());
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
      .run(migrationName);
  })();

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Face match default-off migration left invalid foreign-key references.');
  }
}

if (FEATURE_FLAGS_SCHEMA_ENABLED) {
  ensureFaceMatchDefaultOffSchema();
}

function ensurePaywallUnlocksDefaultOffSchema() {
  const migrationName = 'paywall_unlocks_default_off_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feature_flags'
  `).get();
  if (!tableExists) return;

  if (!applied) {
    createDatabaseBackup('Paywall unlocks default-off migration');
    db.transaction(() => {
      db.prepare(`
        UPDATE feature_flags SET enabled = 0, updated_at = ? WHERE name = 'paywallUnlocksEnabled'
      `).run(Date.now());
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run(migrationName);
    })();
  }

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Paywall unlocks default-off migration left invalid foreign-key references.');
  }
}

if (FEATURE_FLAGS_SCHEMA_ENABLED) {
  ensurePaywallUnlocksDefaultOffSchema();
}

// Ledger status transition graph:
//   pending -> available -> paid_out -> reversed
// Invalid transitions are rejected inside a transaction.
const LEDGER_VALID_TRANSITIONS = new Map([
  ['pending', ['available']],
  ['available', ['paid_out']],
  ['paid_out', ['reversed']],
  ['reversed', []], // terminal state
]);

function isValidLedgerTransition(fromStatus, toStatus) {
  const allowed = LEDGER_VALID_TRANSITIONS.get(fromStatus) || [];
  return allowed.includes(toStatus);
}

// Ensure ledger statuses table/index exists for efficient status lookups
function ensureLedgerStatusSchema() {
  const migrationName = 'ledger_status_transitions_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  if (!applied) {
    createDatabaseBackup('Ledger status transition migration');
    db.transaction(() => {
      // No new table needed; we enforce validity in application code
      // via isValidLedgerTransition() and transaction-wrapped updates.
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run(migrationName);
    })();
  }
}

if (PAYMENTS_ENABLED) {
  ensureLedgerStatusSchema();
}

// Ensure payouts table exists
function ensurePayoutsTableSchema() {
  const migrationName = 'payouts_table_v1';
  const applied = db.prepare(`
    SELECT 1 FROM schema_migrations WHERE name = ?
  `).get(migrationName);
  const tableExists = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payouts'
  `).get();
  if (!applied || !tableExists) {
    createDatabaseBackup('Payouts table migration');
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS payouts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date INTEGER NOT NULL,
          amount_minor INTEGER NOT NULL,
          bank_reference TEXT NOT NULL,
          admin_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL
        );
      `);
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run(migrationName);
    })();
  }
}

// Gallery token generation and status tracking
const GALLERY_TOKEN_PREFIX = 'ug_';

// Valid receipt payment statuses
const RECEIPT_STATUSES = ['pending', 'paid', 'refunded', 'cancelled', 'gallery_ready', 'unlocked_paid'];

// Validate receipt payment status
function isValidReceiptStatus(status) {
  return RECEIPT_STATUSES.includes(status);
}

// Generate an opaque gallery token
function generateGalleryToken() {
  return crypto.randomBytes(24).toString('base64url');
}

if (PAYMENTS_ENABLED) {
  ensurePayoutsTableSchema();
}

// Disputes table schema migration
function ensureDisputesTableSchema() {
  const migrationName = 'disputes_table_v1';
  const applied = db.prepare(`SELECT 1 FROM schema_migrations WHERE name = ?`).get(migrationName);
  const tableExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'disputes'`).get();
  if (!applied || !tableExists) {
    createDatabaseBackup('Disputes table migration');
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS disputes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          receipt_id INTEGER NOT NULL,
          opened_by INTEGER NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          opened_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
          deadline_at INTEGER NOT NULL,
          resolved_at INTEGER,
          resolution_note TEXT,
          FOREIGN KEY (receipt_id) REFERENCES receipts (id) ON DELETE CASCADE,
          FOREIGN KEY (opened_by) REFERENCES users (id) ON DELETE CASCADE
        );
      `);
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run(migrationName);
    })();
  }
}

if (PAYMENTS_ENABLED) {
  ensureDisputesTableSchema();
}

// Rebuild the payment tables so the columns and status values used by the
// payment/receipt/ledger code (kept for when payments are enabled) exist on
// fresh and upgraded databases without removing any payment data.
function ensurePaymentSchemaV2() {
  const migrationName = 'payments_schema_v2';
  const applied = db.prepare(`SELECT 1 FROM schema_migrations WHERE name = ?`).get(migrationName);
  // Ensure the receipts table exists before inspecting its columns.
  // This makes the migration idempotent for fresh databases or
  // databases that skipped an earlier migration step.
  db.exec(`
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_id TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      amount_minor INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      payment_method TEXT NOT NULL DEFAULT 'paystack',
      payment_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded', 'cancelled')),
      paid_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      idempotency_key TEXT
    )
  `);

  // Ensure the creator_ledger table exists before referencing it.
  // This makes the migration idempotent for fresh databases or
  // databases that skipped an earlier migration step.
  db.exec(`
    CREATE TABLE IF NOT EXISTS creator_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receipt_id INTEGER REFERENCES receipts(id) ON DELETE SET NULL,
      gross_minor INTEGER NOT NULL DEFAULT 0,
      platform_fee_minor INTEGER NOT NULL DEFAULT 0,
      net_minor INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'settled')),
      created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);

  // Ensure the unlock_entitlements table exists, as it is referenced
  // inside this migration (e.g. insertUnlockEntitlement, getUnlockEntitlement).
  // This makes the migration idempotent for fresh databases or
  // databases that skipped an earlier migration step.
  db.exec(`
    CREATE TABLE IF NOT EXISTS unlock_entitlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      paid_at INTEGER,
      payment_reference TEXT,
      UNIQUE (user_id, item_type, item_id, creator_id)
    )
  `);

  const receiptColumns = new Set(
    db.pragma('table_info(receipts)').map((column) => column.name),
  );
  const ledgerColumns = new Set(
    db.pragma('table_info(creator_ledger)').map((column) => column.name),
  );
  const needsReceiptRebuild = !receiptColumns.has('idempotency_key');
  const needsLedgerRebuild = !ledgerColumns.has('reference_id') ||
    !ledgerColumns.has('amount_minor') ||
    !ledgerColumns.has('creator_net_minor');
  if (applied && !needsReceiptRebuild && !needsLedgerRebuild) return;

  createDatabaseBackup('Payments schema v2 migration');
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      if (needsReceiptRebuild) {
        db.exec(`
          CREATE TABLE receipts_payment_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reference_id TEXT UNIQUE NOT NULL,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            item_type TEXT NOT NULL,
            item_id INTEGER NOT NULL,
            amount_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'USD',
            payment_method TEXT NOT NULL DEFAULT 'paystack',
            payment_status TEXT NOT NULL DEFAULT 'pending'
              CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded', 'cancelled')),
            paid_at INTEGER,
            created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            idempotency_key TEXT
          );
          INSERT INTO receipts_payment_v2 (
            id, reference_id, user_id, creator_id, item_type, item_id,
            amount_minor, currency, payment_method, payment_status, paid_at,
            created_at, idempotency_key
          )
          SELECT
            id, reference_id, user_id, creator_id, item_type, item_id,
            amount_minor, currency, payment_method, payment_status, paid_at,
            created_at, NULL
          FROM receipts;
          DROP TABLE receipts;
          ALTER TABLE receipts_payment_v2 RENAME TO receipts;
          CREATE UNIQUE INDEX IF NOT EXISTS receipts_idempotency_key_idx
            ON receipts(idempotency_key) WHERE idempotency_key IS NOT NULL;
        `);
      }
      if (needsLedgerRebuild) {
        const referenceExpr = ledgerColumns.has('reference_id')
          ? `COALESCE(reference_id, (
               SELECT r.reference_id FROM receipts r WHERE r.id = creator_ledger.receipt_id
             ))`
          : `(SELECT r.reference_id FROM receipts r WHERE r.id = creator_ledger.receipt_id)`;
        const amountExpr = ledgerColumns.has('amount_minor')
          ? 'amount_minor'
          : (ledgerColumns.has('gross_minor') ? 'gross_minor' : '0');
        const netExpr = ledgerColumns.has('creator_net_minor')
          ? 'creator_net_minor'
          : (ledgerColumns.has('net_minor') ? 'net_minor' : '0');
        db.exec(`
          CREATE TABLE creator_ledger_payment_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            receipt_id INTEGER REFERENCES receipts(id) ON DELETE SET NULL,
            reference_id TEXT,
            amount_minor INTEGER NOT NULL DEFAULT 0,
            platform_fee_minor INTEGER NOT NULL DEFAULT 0,
            creator_net_minor INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN (
                'pending', 'available', 'paid_out', 'reversed',
                'credited', 'held_in_escrow', 'settled'
              )),
            created_at INTEGER NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          );
          INSERT INTO creator_ledger_payment_v2 (
            id, creator_id, receipt_id, reference_id, amount_minor,
            platform_fee_minor, creator_net_minor, status, created_at
          )
          SELECT
            id, creator_id, receipt_id, ${referenceExpr}, ${amountExpr},
            platform_fee_minor, ${netExpr}, status, created_at
          FROM creator_ledger;
          DROP TABLE creator_ledger;
          ALTER TABLE creator_ledger_payment_v2 RENAME TO creator_ledger;
          CREATE INDEX IF NOT EXISTS creator_ledger_reference_idx
            ON creator_ledger(reference_id);
          CREATE INDEX IF NOT EXISTS creator_ledger_receipt_idx
            ON creator_ledger(receipt_id);
        `);
      }
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run(migrationName);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  const violations = db.pragma('foreign_key_check');
  if (violations.length > 0) {
    throw new Error('Payments schema v2 migration left invalid foreign-key references.');
  }
}

if (PAYMENTS_ENABLED) {
  ensurePaymentSchemaV2();
}

function ensureCreatorPhotoUnlockedBySchema() {
  const columns = db.prepare('PRAGMA table_info(creator_photos)').all();
  if (!columns.some((column) => column.name === 'unlockedBy')) {
    createDatabaseBackup('Creator photo unlocks migration');
    db.transaction(() => {
      db.exec("ALTER TABLE creator_photos ADD COLUMN unlockedBy TEXT NOT NULL DEFAULT '[]'");
    })();
  }
}

if (PAYMENTS_ENABLED) {
  ensureCreatorPhotoUnlockedBySchema();
}

function ensureUsernameLowercaseIndex() {
  // Report collisions without changing data.
  const userCollisions = db.prepare(`
    SELECT LOWER(username) AS username_lower, COUNT(*) AS c
    FROM users
    GROUP BY LOWER(username)
    HAVING c > 1
  `).all();
  const pendingCollisions = db.prepare(`
    SELECT LOWER(username) AS username_lower, COUNT(*) AS c
    FROM pending_registrations
    GROUP BY LOWER(username)
    HAVING c > 1
  `).all();
  if (userCollisions.length > 0 || pendingCollisions.length > 0) {
    console.error('[DB] Username lowercase-collision check found duplicates (no changes made):', {
      users: userCollisions.length,
      pendingRegistrations: pendingCollisions.length,
    });
    return;
  }

  const hasUsersIndex = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'users_username_lower_unique_idx'
  `).get();
  const hasPendingIndex = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'pending_registrations_username_lower_unique_idx'
  `).get();
  if (hasUsersIndex && hasPendingIndex) return;

  createDatabaseBackup('username lowercase unique index migration');
  db.transaction(() => {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_unique_idx
      ON users(LOWER(username))
    `);
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS pending_registrations_username_lower_unique_idx
      ON pending_registrations(LOWER(username))
    `);
  })();
}

ensureUsernameLowercaseIndex();

const statements = {
  insertUser: db.prepare(`
    INSERT INTO users (username, email, password_hash, role, spot, phone)
    VALUES (@username, @email, @password_hash, @role, @spot, @phone)
  `),
  hasAcceptedFriendship: db.prepare(`
    SELECT 1 FROM friendships
    WHERE user_low_id = ? AND user_high_id = ? AND status = 'accepted'
  `),
  updatePeopleYouMayKnowPrefs: db.prepare(`
    UPDATE users
    SET hide_pymk = ?, suggest_me = ?, pymk_prompt_answered = 1
    WHERE id = ?
  `),
  saveCreator: db.prepare(`
    INSERT OR IGNORE INTO saved_creators (user_id, creator_identity_id, created_at)
    VALUES (?, ?, ?)
  `),
  unsaveCreator: db.prepare(`
    DELETE FROM saved_creators WHERE user_id = ? AND creator_identity_id = ?
  `),
  isCreatorSaved: db.prepare(`
    SELECT 1 FROM saved_creators WHERE user_id = ? AND creator_identity_id = ?
  `),
  listSavedCreatorIds: db.prepare(`
    SELECT creator_identity_id FROM saved_creators WHERE user_id = ?
  `),
  listSavedCreators: db.prepare(`
    SELECT sc.creator_identity_id, sc.created_at AS saved_at,
           cp.user_id AS creator_user_id, cp.business_name, cp.category,
           cp.hourly_rate, cp.accept_bookings,
           u.username, u.spot
    FROM saved_creators sc
    JOIN creator_profiles cp ON cp.identity_id = sc.creator_identity_id
    JOIN users u ON u.id = cp.user_id
    WHERE sc.user_id = ?
    ORDER BY sc.created_at DESC, sc.creator_identity_id DESC
  `),
  savedCreatorCounts: db.prepare(`
    SELECT creator_identity_id, COUNT(*) AS count
    FROM saved_creators GROUP BY creator_identity_id
  `),
  acceptedFriendIds: db.prepare(`
    SELECT CASE WHEN user_low_id = ? THEN user_high_id ELSE user_low_id END AS other_id
    FROM friendships
    WHERE status = 'accepted' AND (user_low_id = ? OR user_high_id = ?)
  `),
  pymkEligibleCandidates: db.prepare(`
    WITH viewer_friends AS (
      SELECT CASE WHEN user_low_id = @viewer THEN user_high_id ELSE user_low_id END AS friend_id
      FROM friendships
      WHERE status = 'accepted'
        AND (user_low_id = @viewer OR user_high_id = @viewer)
    ),
    mutual AS (
      SELECT CASE WHEN f.user_low_id = vf.friend_id THEN f.user_high_id ELSE f.user_low_id END AS candidate_id,
             COUNT(DISTINCT vf.friend_id) AS mutual_friends
      FROM viewer_friends vf
      JOIN friendships f
        ON f.status = 'accepted'
       AND (f.user_low_id = vf.friend_id OR f.user_high_id = vf.friend_id)
      GROUP BY candidate_id
    )
    SELECT u.id AS id,
           pi.id AS identityId,
           COALESCE(NULLIF(TRIM(u.spot), ''), u.username) AS name,
           u.username AS username,
           CASE WHEN pi.id IS NOT NULL AND u.profile_photo <> ''
             THEN '/identity/' || pi.id || '/photo'
             ELSE NULL END AS photoUrl,
           m.mutual_friends AS mutualFriends
    FROM mutual m
    JOIN users u ON u.id = m.candidate_id
    JOIN users viewer ON viewer.id = @viewer
    LEFT JOIN profile_identities pi
      ON pi.account_id = u.id AND pi.identity_type = 'personal'
    WHERE m.mutual_friends >= 2
      AND u.id <> @viewer
      AND COALESCE(u.role, '') <> 'admin'
      AND u.email_verified = 1
      AND u.age_confirmed_at IS NOT NULL AND u.age_confirmed_at > 0
      AND u.suggest_me = 1
      AND viewer.hide_pymk = 0
      AND COALESCE(viewer.role, '') <> 'admin'
      AND viewer.email_verified = 1
      AND viewer.age_confirmed_at IS NOT NULL AND viewer.age_confirmed_at > 0
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = u.id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > @now)
      )
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = @viewer AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > @now)
      )
      AND NOT EXISTS (
        SELECT 1 FROM friendships f2
        WHERE f2.user_low_id = CASE WHEN @viewer < u.id THEN @viewer ELSE u.id END
          AND f2.user_high_id = CASE WHEN @viewer < u.id THEN u.id ELSE @viewer END
          AND f2.status IN ('pending', 'accepted')
      )
      AND NOT EXISTS (
        SELECT 1 FROM declined_friend_requests d
        WHERE d.user_low_id = CASE WHEN @viewer < u.id THEN @viewer ELSE u.id END
          AND d.user_high_id = CASE WHEN @viewer < u.id THEN u.id ELSE @viewer END
      )
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = @viewer AND b.blocked_id = u.id)
           OR (b.blocker_id = u.id AND b.blocked_id = @viewer)
      )
      AND NOT EXISTS (
        SELECT 1 FROM pymk_hidden_interests h
        WHERE (h.viewer_user_id = @viewer AND h.candidate_user_id = u.id)
           OR (h.viewer_user_id = u.id AND h.candidate_user_id = @viewer)
      )
    ORDER BY m.mutual_friends DESC, u.id ASC
  `),
  getPymkDailyState: db.prepare(`
    SELECT reroll_used FROM pymk_daily_state
    WHERE viewer_user_id = ? AND state_date = ?
  `),
  insertPymkDailyState: db.prepare(`
    INSERT OR IGNORE INTO pymk_daily_state (
      viewer_user_id, state_date, reroll_used, updated_at
    ) VALUES (?, ?, 0, ?)
  `),
  markPymkDailyRerollUsed: db.prepare(`
    UPDATE pymk_daily_state
    SET reroll_used = 1, updated_at = ?
    WHERE viewer_user_id = ? AND state_date = ? AND reroll_used = 0
  `),
  deactivatePymkDailyCards: db.prepare(`
    UPDATE pymk_daily_cards
    SET active = 0
    WHERE viewer_user_id = ? AND served_date = ? AND active = 1
  `),
  insertPymkDailyCard: db.prepare(`
    INSERT OR IGNORE INTO pymk_daily_cards (
      viewer_user_id, served_date, candidate_user_id, position, active, created_at
    ) VALUES (?, ?, ?, ?, 1, ?)
  `),
  listPymkDailyActiveIds: db.prepare(`
    SELECT candidate_user_id
    FROM pymk_daily_cards
    WHERE viewer_user_id = ? AND served_date = ? AND active = 1
    ORDER BY position ASC, candidate_user_id ASC
  `),
  listPymkDailyServedIds: db.prepare(`
    SELECT candidate_user_id
    FROM pymk_daily_cards
    WHERE viewer_user_id = ? AND served_date = ?
  `),
  prunePymkDailyState: db.prepare(`
    DELETE FROM pymk_daily_state
    WHERE state_date < ?
  `),
  prunePymkDailyCards: db.prepare(`
    DELETE FROM pymk_daily_cards
    WHERE served_date < ?
  `),
  insertPymkHiddenInterest: db.prepare(`
    INSERT OR IGNORE INTO pymk_hidden_interests (
      viewer_user_id, candidate_user_id, created_at
    ) VALUES (?, ?, ?)
  `),
  setPersonalMapVisibility: db.prepare(`
    UPDATE profile_identities
    SET show_on_map = ?
    WHERE id = ? AND account_id = ? AND identity_type = 'personal'
  `),
  setPersonalSharing: db.prepare(`
    UPDATE profile_identities
    SET sharing_mode = ?, sharing_expires_at = ?
    WHERE id = ? AND account_id = ? AND identity_type = 'personal'
  `),
  expirePersonalSharing: db.prepare(`
    UPDATE profile_identities
    SET sharing_mode = 'ghost', sharing_expires_at = NULL
    WHERE identity_type = 'personal' AND sharing_mode = 'friends'
      AND (sharing_expires_at IS NULL OR sharing_expires_at <= ?)
  `),
  hidePersonalSharingForAccount: db.prepare(`
    UPDATE profile_identities
    SET sharing_mode = 'ghost', sharing_expires_at = NULL
    WHERE account_id = ? AND identity_type = 'personal' AND sharing_mode = 'friends'
  `),
  findExpiredPersonalSharing: db.prepare(`
    SELECT account_id
    FROM profile_identities
    WHERE identity_type = 'personal' AND sharing_mode = 'friends'
      AND (sharing_expires_at IS NULL OR sharing_expires_at <= ?)
  `),
  updatePersonalProfile: db.prepare(`
    UPDATE users
    SET spot = @spot, bio = @bio
    WHERE id = @id
  `),
  findPersonalDisplayName: db.prepare(`
    SELECT spot FROM users WHERE id = ?
  `),
  findCreatorDisplayName: db.prepare(`
    SELECT business_name FROM creator_profiles WHERE user_id = ?
  `),
  incrementProfileNameChangeDay: db.prepare(`
    INSERT INTO profile_name_change_days (user_id, utc_date, change_count)
    VALUES (@user_id, @utc_date, 1)
    ON CONFLICT(user_id, utc_date) DO UPDATE SET
      change_count = change_count + 1
    WHERE change_count < 3
  `),
  updateCreatorProfileBasics: db.prepare(`
    UPDATE creator_profiles
    SET business_name = @business_name,
        business_name_key = @business_name_key,
        bio = @bio
    WHERE user_id = @user_id
  `),
  findByLoginIdentifier: db.prepare(`
    SELECT id, username, email, email_verified, password_hash, role, spot, phone, bio,
           verified, allow_gemini, hourly_rate, accept_bookings,
           face_match_opt_in, age_confirmed_at, password_auth_enabled, google_subject,
           privacy_policy_accepted_at, privacy_policy_version,
           terms_accepted_at, terms_version,
           (profile_photo <> '') AS has_profile_photo, created_at
    FROM users
    WHERE username = @identifier COLLATE NOCASE
       OR email = @identifier COLLATE NOCASE
    LIMIT 1
  `),
  confirmUserAge: db.prepare(`
    UPDATE users
    SET age_confirmed_at = @confirmed_at
    WHERE id = @id AND (age_confirmed_at IS NULL OR age_confirmed_at <= 0)
  `),
  findByEmail: db.prepare(`
    SELECT id, email, email_verified
    FROM users
    WHERE email = ? COLLATE NOCASE
  `),
  findAccountByEmail: db.prepare(`
    SELECT id, username, email, email_verified, password_hash, password_auth_enabled,
           google_subject, role, age_confirmed_at, privacy_policy_accepted_at,
           privacy_policy_version, terms_accepted_at, terms_version
    FROM users
    WHERE email = ? COLLATE NOCASE
  `),
  findByGoogleSubject: db.prepare(`
    SELECT id, username, email, email_verified, password_hash, password_auth_enabled,
           google_subject, role, age_confirmed_at, privacy_policy_accepted_at,
           privacy_policy_version, terms_accepted_at, terms_version
    FROM users
    WHERE google_subject = ?
  `),
  findGoogleLinkForUser: db.prepare(`
    SELECT id, email, password_auth_enabled, password_hash, google_subject
    FROM users WHERE id = ?
  `),
  setPrivacyPolicyAcceptance: db.prepare(`
    UPDATE users
    SET privacy_policy_accepted_at = ?, privacy_policy_version = ?
    WHERE id = ?
  `),
  setLegalAcceptance: db.prepare(`
    UPDATE users
    SET privacy_policy_accepted_at = @accepted_at,
        privacy_policy_version = @version,
        terms_accepted_at = @accepted_at,
        terms_version = @version
    WHERE id = @user_id
  `),
  insertGoogleAuthState: db.prepare(`
    INSERT INTO google_auth_states (
      state_hash, browser_hash, purpose, user_id, expires_at, created_at
    )
    VALUES (
      @state_hash, @browser_hash, @purpose, @user_id, @expires_at, @created_at
    )
  `),
  findGoogleAuthState: db.prepare(`
    SELECT state_hash, browser_hash, purpose, user_id, expires_at
    FROM google_auth_states WHERE state_hash = ?
  `),
  deleteGoogleAuthState: db.prepare(`
    DELETE FROM google_auth_states WHERE state_hash = ?
  `),
  deleteExpiredGoogleAuthStates: db.prepare(`
    DELETE FROM google_auth_states WHERE expires_at <= ?
  `),
  insertGoogleOnboardingToken: db.prepare(`
    INSERT INTO google_onboarding_tokens (
      token_hash, google_subject, email, expires_at, created_at
    )
    VALUES (@token_hash, @google_subject, @email, @expires_at, @created_at)
  `),
  findGoogleOnboardingToken: db.prepare(`
    SELECT token_hash, google_subject, email, expires_at
    FROM google_onboarding_tokens WHERE token_hash = ?
  `),
  deleteGoogleOnboardingToken: db.prepare(`
    DELETE FROM google_onboarding_tokens WHERE token_hash = ?
  `),
  deleteExpiredGoogleOnboardingTokens: db.prepare(`
    DELETE FROM google_onboarding_tokens WHERE expires_at <= ?
  `),
  insertGoogleUser: db.prepare(`
    INSERT INTO users (
      username, email, email_verified, verified_at, password_hash,
      password_auth_enabled, google_subject, role, spot, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (
      @username, @email, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      @password_hash, 0, @google_subject, NULL, @spot, @age_confirmed_at,
      @privacy_policy_accepted_at, @privacy_policy_version,
      @terms_accepted_at, @terms_version
    )
  `),
  linkGoogleIdentity: db.prepare(`
    UPDATE users
    SET google_subject = @google_subject
    WHERE id = @user_id
      AND email = @email COLLATE NOCASE
      AND (google_subject IS NULL OR google_subject = @google_subject)
  `),
  unlinkGoogleIdentity: db.prepare(`
    UPDATE users SET google_subject = NULL
    WHERE id = ? AND google_subject IS NOT NULL AND password_auth_enabled = 1
  `),
  setUserEmail: db.prepare(`
    UPDATE users
    SET email = @email, email_verified = 0, verified_at = NULL
    WHERE id = @id AND (email IS NULL OR email = '')
  `),
  setPendingUserEmail: db.prepare(`
    UPDATE users
    SET email = @email, email_verified = 0, verified_at = NULL
    WHERE id = @id AND email IS NOT NULL AND email <> '' AND email_verified = 0
  `),
  invalidateEmailVerificationCode: db.prepare(`
    INSERT INTO email_verification_codes (
      user_id, code_hash, salt, expires_at, attempts, last_sent_at
    )
    VALUES (@user_id, 'invalidated', 'invalidated', @expires_at, 5, @last_sent_at)
    ON CONFLICT(user_id) DO UPDATE SET
      code_hash = 'invalidated',
      salt = 'invalidated',
      expires_at = excluded.expires_at,
      attempts = 5,
      last_sent_at = excluded.last_sent_at
  `),
  setPasswordHash: db.prepare(`
    UPDATE users SET password_hash = ?, password_auth_enabled = 1 WHERE id = ?
  `),
  findPasswordHash: db.prepare('SELECT password_hash FROM users WHERE id = ?'),
  updatePasswordAndDeleteOtherSessions: db.prepare(`
    UPDATE users
    SET password_hash = @password_hash, password_auth_enabled = 1
    WHERE id = @user_id
  `),
  deleteOtherSessions: db.prepare(`
    DELETE FROM sessions WHERE user_id = ? AND id <> ?
  `),
  listOtherSessionIds: db.prepare(`
    SELECT id FROM sessions WHERE user_id = ? AND id <> ?
  `),
  setFaceMatchOptIn: db.prepare(`
    UPDATE users SET face_match_opt_in = ?,
      face_match_consent_at = CASE WHEN ? = 1 THEN ? ELSE face_match_consent_at END,
      face_match_consent_version = CASE WHEN ? = 1 THEN ? ELSE face_match_consent_version END,
      face_reference_updated_at = CASE WHEN ? = 1 THEN face_reference_updated_at ELSE NULL END,
      face_id = CASE WHEN ? = 1 THEN face_id ELSE '' END
    WHERE id = ?
  `),
  isFaceMatchOptedIn: db.prepare(`
    SELECT face_match_opt_in FROM users WHERE id = ?
  `),
  getFaceMatchState: db.prepare(`
    SELECT face_match_opt_in, face_match_consent_at, face_match_consent_version,
      face_reference_updated_at,
      face_reference_last_changed_at,
      (face_id <> '') AS has_reference_image
    FROM users WHERE id = ?
  `),
  recordFaceReferenceChange: db.prepare(`
    UPDATE users SET face_reference_last_changed_at = ? WHERE id = ?
  `),
  setCreatorMessagePolicy: db.prepare(`
    UPDATE creator_profiles SET message_policy = ? WHERE user_id = ?
  `),
  findNotificationPreferences: db.prepare(`
    SELECT messages, bookings, likes, comments
    FROM notification_preferences WHERE user_id = ?
  `),
  saveNotificationPreferences: db.prepare(`
    INSERT INTO notification_preferences (user_id, messages, bookings, likes, comments)
    VALUES (@user_id, @messages, @bookings, @likes, @comments)
    ON CONFLICT(user_id) DO UPDATE SET
      messages = excluded.messages,
      bookings = excluded.bookings,
      likes = excluded.likes,
      comments = excluded.comments
  `),
  insertUserBlock: db.prepare(`
    INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at)
    VALUES (?, ?, ?)
  `),
  deleteFriendshipPair: db.prepare(`
    DELETE FROM friendships
    WHERE user_low_id = ? AND user_high_id = ?
  `),
  findFriendRequestTargetByUsername: db.prepare(`
    SELECT id, role, age_confirmed_at, email_verified
    FROM users
    WHERE username = ? COLLATE NOCASE
  `),
  isEligibleFriendTarget: db.prepare(`
    SELECT 1
    FROM users u
    WHERE u.id = ?
      AND u.role IN ('client', 'photographer')
      AND u.age_confirmed_at > 0
      AND u.email_verified = 1
      AND EXISTS (
        SELECT 1 FROM profile_identities i
        WHERE i.account_id = u.id AND i.identity_type = 'personal'
      )
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = u.id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > ?)
      )
  `),
  findFriendshipPair: db.prepare(`
    SELECT user_low_id, user_high_id, requester_id, status, created_at, updated_at
    FROM friendships
    WHERE user_low_id = ? AND user_high_id = ?
  `),
  countPendingFriendshipsByRequester: db.prepare(`
    SELECT COUNT(*) AS count
    FROM friendships
    WHERE requester_id = ? AND status = 'pending'
  `),
  insertFriendship: db.prepare(`
    INSERT INTO friendships (
      user_low_id, user_high_id, requester_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, 'pending', ?, ?)
  `),
  acceptFriendshipByReceiver: db.prepare(`
    UPDATE friendships
    SET status = 'accepted', updated_at = ?
    WHERE user_low_id = ? AND user_high_id = ? AND status = 'pending'
      AND requester_id <> ?
  `),
  declineFriendshipByReceiver: db.prepare(`
    DELETE FROM friendships
    WHERE user_low_id = ? AND user_high_id = ? AND status = 'pending'
      AND requester_id <> ?
  `),
  recordDeclinedFriendRequest: db.prepare(`
    INSERT INTO declined_friend_requests (user_low_id, user_high_id, declined_at)
    VALUES (?, ?, ?)
    ON CONFLICT (user_low_id, user_high_id) DO UPDATE SET
      declined_at = excluded.declined_at
  `),
  hasRecentDeclinedFriendRequest: db.prepare(`
    SELECT 1 FROM declined_friend_requests
    WHERE user_low_id = ? AND user_high_id = ? AND declined_at > ?
  `),
  deleteExpiredDeclinedFriendRequests: db.prepare(`
    DELETE FROM declined_friend_requests WHERE declined_at <= ?
  `),
  cancelFriendshipByRequester: db.prepare(`
    DELETE FROM friendships
    WHERE user_low_id = ? AND user_high_id = ? AND status = 'pending'
      AND requester_id = ?
  `),
  removeAcceptedFriendship: db.prepare(`
    DELETE FROM friendships
    WHERE user_low_id = ? AND user_high_id = ? AND status = 'accepted'
  `),
  listFriendshipsForAccount: db.prepare(`
    SELECT f.user_low_id, f.user_high_id, f.requester_id, f.status,
           f.created_at, u.id AS other_user_id, u.username, u.spot,
           (u.profile_photo <> '') AS has_avatar_photo,
           (SELECT pi.id FROM profile_identities pi
            WHERE pi.account_id = u.id AND pi.identity_type = 'personal'
            LIMIT 1) AS personal_identity_id
    FROM friendships f
    JOIN users u ON u.id = CASE
      WHEN f.user_low_id = @user_id THEN f.user_high_id
      ELSE f.user_low_id
    END
    WHERE (f.user_low_id = @user_id OR f.user_high_id = @user_id)
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = u.id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > @now)
      )
    ORDER BY f.created_at DESC, f.user_low_id, f.user_high_id
  `),
  deleteUserBlock: db.prepare('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?'),
  insertFaceMatchConsent: db.prepare(`
    INSERT OR REPLACE INTO face_match_consents (user_id, consent_version, consented_at, revoked_at)
    VALUES (@user_id, @consent_version, @consented_at, @revoked_at)
  `),
  getFaceMatchConsent: db.prepare(`
    SELECT consented_at, revoked_at FROM face_match_consents WHERE user_id = ? AND revoked_at IS NULL
  `),
  listFaceMatchConsents: db.prepare(`
    SELECT consent_version, consented_at, revoked_at FROM face_match_consents WHERE user_id = ?
  `),
  listBlockedUsers: db.prepare(`
    SELECT users.id, users.username, users.spot
    FROM user_blocks
    JOIN users ON users.id = user_blocks.blocked_id
    WHERE user_blocks.blocker_id = ?
    ORDER BY users.username COLLATE NOCASE, users.id
  `),
  areUsersBlocked: db.prepare(`
    SELECT 1 FROM user_blocks
    WHERE (blocker_id = ? AND blocked_id = ?)
       OR (blocker_id = ? AND blocked_id = ?)
    LIMIT 1
  `),
  hasAcceptedBookingBetween: db.prepare(`
    SELECT 1 FROM bookings
    WHERE status = 'accepted'
      AND ((client_id = @first_id AND photographer_id = @second_id)
        OR (client_id = @second_id AND photographer_id = @first_id))
    LIMIT 1
  `),
  hasFutureAcceptedBooking: db.prepare(`
    SELECT 1 FROM bookings
    WHERE status = 'accepted' AND completed_at IS NULL
      AND (client_id = @user_id OR photographer_id = @user_id)
      AND (
        event_date > strftime('%Y-%m-%d', 'now')
        OR (event_date = strftime('%Y-%m-%d', 'now')
          AND event_time > strftime('%H:%M', 'now'))
      )
    LIMIT 1
  `),
  listOwnedFilesForAccount: db.prepare(`
    SELECT 'avatar' AS kind, profile_photo AS file_name
    FROM users WHERE id = ? AND profile_photo <> ''
    UNION ALL
    SELECT 'creator-avatar', profile_photo
    FROM creator_profiles WHERE user_id = ? AND profile_photo <> ''
    UNION ALL
    SELECT 'post', photo_filename
    FROM posts WHERE owner_id = ?
    UNION ALL
    SELECT 'upload', file_name
    FROM creator_photos WHERE owner_id = ?
    UNION ALL
    SELECT 'upload', file_name
    FROM chat_uploads WHERE owner_id = ?
  `),
  listRegisteredFileNames: db.prepare(`
    SELECT profile_photo AS file_name
    FROM users WHERE profile_photo <> ''
    UNION
    SELECT profile_photo
    FROM creator_profiles WHERE profile_photo <> ''
    UNION
    SELECT photo_filename
    FROM posts
    UNION
    SELECT file_name
    FROM creator_photos
    UNION
    SELECT file_name
    FROM chat_uploads
  `),
  deleteAccount: db.prepare(`
    DELETE FROM users WHERE id = ? AND (role IS NULL OR role <> 'admin')
  `),
  upsertPasswordResetToken: db.prepare(`
    INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at)
    VALUES (@user_id, @token_hash, @expires_at, @created_at)
    ON CONFLICT(user_id) DO UPDATE SET
      token_hash = excluded.token_hash,
      expires_at = excluded.expires_at,
      created_at = excluded.created_at
  `),
  findValidPasswordResetToken: db.prepare(`
    SELECT tokens.user_id
    FROM password_reset_tokens AS tokens
    JOIN users ON users.id = tokens.user_id
    WHERE tokens.token_hash = ? AND tokens.expires_at > ?
      AND users.email_verified = 1
  `),
  deletePasswordResetToken: db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?'),
  deletePasswordResetTokenByHash: db.prepare(
    'DELETE FROM password_reset_tokens WHERE token_hash = ?',
  ),
  upsertEmailVerificationCode: db.prepare(`
    INSERT INTO email_verification_codes (
      user_id, code_hash, salt, expires_at, attempts, last_sent_at
    )
    VALUES (@user_id, @code_hash, @salt, @expires_at, 0, @last_sent_at)
    ON CONFLICT(user_id) DO UPDATE SET
      code_hash = excluded.code_hash,
      salt = excluded.salt,
      expires_at = excluded.expires_at,
      attempts = 0,
      last_sent_at = excluded.last_sent_at
  `),
  upsertPendingRegistration: db.prepare(`
    INSERT INTO pending_registrations (
      email, username, spot, password_hash, phone, flow_token_hash, existing_email,
      age_confirmed_at, privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version,
      code_hash, salt, code_expires_at, attempts, last_sent_at, expires_at, created_at
    )
    VALUES (
      @email, @username, @spot, @password_hash, @phone, @flow_token_hash, @existing_email,
      @age_confirmed_at, @privacy_policy_accepted_at, @privacy_policy_version,
      @terms_accepted_at, @terms_version,
      @code_hash, @salt, @code_expires_at, @attempts, @last_sent_at, @expires_at, @created_at
    )
    ON CONFLICT(email) DO UPDATE SET
      username = excluded.username,
      spot = excluded.spot,
      password_hash = excluded.password_hash,
      phone = excluded.phone,
      flow_token_hash = excluded.flow_token_hash,
      existing_email = excluded.existing_email,
      age_confirmed_at = excluded.age_confirmed_at,
      privacy_policy_accepted_at = excluded.privacy_policy_accepted_at,
      privacy_policy_version = excluded.privacy_policy_version,
      terms_accepted_at = excluded.terms_accepted_at,
      terms_version = excluded.terms_version,
      code_hash = excluded.code_hash,
      salt = excluded.salt,
      code_expires_at = excluded.code_expires_at,
      attempts = excluded.attempts,
      last_sent_at = COALESCE(excluded.last_sent_at, pending_registrations.last_sent_at),
      expires_at = excluded.expires_at,
      created_at = excluded.created_at
  `),
  findPendingRegistrationByEmail: db.prepare(`
    SELECT email, username, spot, password_hash, phone, flow_token_hash,
           existing_email, age_confirmed_at, privacy_policy_accepted_at,
           privacy_policy_version, code_hash, salt, code_expires_at, attempts, last_sent_at,
           expires_at, created_at
    FROM pending_registrations
    WHERE email = ? COLLATE NOCASE
  `),
  findPendingRegistrationByUsername: db.prepare(`
    SELECT email FROM pending_registrations
    WHERE username = ? COLLATE NOCASE
  `),
  findPendingRegistrationByFlowTokenHash: db.prepare(`
    SELECT email, username, spot, password_hash, phone, flow_token_hash,
           existing_email, age_confirmed_at, privacy_policy_accepted_at,
           privacy_policy_version, terms_accepted_at, terms_version,
           code_hash, salt, code_expires_at, attempts, last_sent_at,
           expires_at, created_at
    FROM pending_registrations
    WHERE flow_token_hash = ?
  `),
  updatePendingRegistrationCode: db.prepare(`
    UPDATE pending_registrations
    SET code_hash = ?, salt = ?, code_expires_at = ?,
        attempts = 0, last_sent_at = ?
    WHERE flow_token_hash = ?
  `),
  touchPendingRegistrationSend: db.prepare(`
    UPDATE pending_registrations
    SET last_sent_at = ?
    WHERE flow_token_hash = ?
  `),
  updatePendingRegistrationEmail: db.prepare(`
    UPDATE pending_registrations
    SET email = ?, existing_email = ?, code_hash = NULL, salt = NULL,
        code_expires_at = NULL, attempts = 0
    WHERE flow_token_hash = ?
  `),
  incrementPendingRegistrationAttempt: db.prepare(`
    UPDATE pending_registrations
    SET attempts = attempts + 1
    WHERE flow_token_hash = ? AND attempts = ? AND expires_at > ?
  `),
  deleteExpiredPendingRegistrations: db.prepare(`
    DELETE FROM pending_registrations WHERE expires_at <= ?
  `),
  deletePendingRegistrationByFlowTokenHash: db.prepare(`
    DELETE FROM pending_registrations WHERE flow_token_hash = ?
  `),
  insertVerifiedUser: db.prepare(`
    INSERT INTO users (
      username, email, email_verified, verified_at, password_hash,
      role, spot, phone, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version,
      terms_accepted_at, terms_version
    )
    VALUES (
      @username, @email, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      @password_hash, NULL, @spot, @phone, @age_confirmed_at,
      @privacy_policy_accepted_at, @privacy_policy_version,
      @terms_accepted_at, @terms_version
    )
  `),
  findEmailVerificationCode: db.prepare(`
    SELECT user_id, code_hash, salt, expires_at, attempts, last_sent_at
    FROM email_verification_codes
    WHERE user_id = ?
  `),
  incrementEmailVerificationAttempt: db.prepare(`
    UPDATE email_verification_codes
    SET attempts = attempts + 1
    WHERE user_id = ? AND attempts = ? AND expires_at > ?
  `),
  deleteEmailVerificationCode: db.prepare(
    'DELETE FROM email_verification_codes WHERE user_id = ?',
  ),
  markEmailVerified: db.prepare(`
    UPDATE users
    SET email_verified = 1,
        verified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ? AND email IS NOT NULL AND email <> '' AND email_verified = 0
  `),
  deleteSessionsForUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  setUserRole: db.prepare(`
    UPDATE users
    SET role = ?
    WHERE id = ? AND role IS NULL
  `),
  findByUsername: db.prepare(`
    SELECT id, username, email, email_verified, password_hash, role, spot, phone, bio,
           verified, allow_gemini, hourly_rate, accept_bookings,
           (profile_photo <> '') AS has_profile_photo, created_at
    FROM users
    WHERE username = ?
  `),
  findById: db.prepare(`
    SELECT id, username, email, email_verified, role, spot, phone, bio, verified, allow_gemini,
           hourly_rate, accept_bookings, face_match_opt_in, age_confirmed_at,
           hide_pymk, suggest_me, pymk_prompt_answered,
           (profile_photo <> '') AS has_profile_photo,
           created_at
    FROM users
    WHERE id = ?
  `),
  updateProfile: db.prepare(`
    UPDATE users
    SET spot = @spot,
        phone = @phone,
        bio = @bio,
        allow_gemini = @allow_gemini,
        hourly_rate = @hourly_rate,
        accept_bookings = @accept_bookings
    WHERE id = @id
  `),
  setProfilePhoto: db.prepare('UPDATE users SET profile_photo = @profile_photo WHERE id = @id'),
  setCreatorProfilePhoto: db.prepare(
    'UPDATE creator_profiles SET profile_photo = ? WHERE user_id = ?',
  ),
  updateUserPhone: db.prepare('UPDATE users SET phone = ? WHERE id = ?'),
  updateUserAllowGemini: db.prepare('UPDATE users SET allow_gemini = ? WHERE id = ?'),
  getProfilePhoto: db.prepare('SELECT profile_photo FROM users WHERE id = ?'),
  insertSession: db.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (
      @id,
      @user_id,
      COALESCE(
        @active_identity_id,
        (SELECT id FROM profile_identities
         WHERE account_id = @user_id AND identity_type = 'personal')
      ),
      @expires_at
    )
  `),
  findSession: db.prepare(`
    SELECT s.id, s.user_id, s.active_identity_id, s.expires_at,
           u.id AS user_id_value, u.username, u.role, u.spot, u.phone,
           u.email, u.email_verified, u.verified_at, u.age_confirmed_at,
           u.privacy_policy_accepted_at, u.privacy_policy_version,
           u.terms_accepted_at, u.terms_version,
           u.bio, u.verified, u.allow_gemini, u.face_match_opt_in,
           u.hide_pymk, u.suggest_me, u.pymk_prompt_answered,
           u.hourly_rate, u.accept_bookings,
           (u.profile_photo <> '') AS has_profile_photo, u.created_at,
           i.identity_type AS active_identity_type,
           i.show_on_map AS personal_map_visible,
           i.sharing_mode AS personal_sharing_mode,
           i.sharing_expires_at AS personal_sharing_expires_at,
           cp.business_name AS creator_business_name,
           cp.category AS creator_category,
           cp.profile_photo AS creator_profile_photo,
           cp.bio AS creator_bio,
           cp.hourly_rate AS creator_hourly_rate_minor,
           cp.gear AS creator_gear,
           cp.accept_bookings AS creator_accept_bookings,
           cp.message_policy AS creator_message_policy
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    JOIN profile_identities i
      ON i.id = s.active_identity_id AND i.account_id = u.id
    LEFT JOIN creator_profiles cp
      ON cp.identity_id = i.id AND i.identity_type = 'creator'
    WHERE s.id = ? AND s.expires_at > ?
  `),
  findPersonalIdentityByAccountId: db.prepare(`
    SELECT id, account_id, identity_type, show_on_map,
           sharing_mode, sharing_expires_at
    FROM profile_identities
    WHERE account_id = ? AND identity_type = 'personal'
  `),
  findIdentityById: db.prepare(`
    SELECT i.id, i.account_id, i.identity_type, u.username, u.spot, u.profile_photo,
           cp.business_name, cp.category, cp.profile_photo AS creator_profile_photo
    FROM profile_identities i
    JOIN users u ON u.id = i.account_id
    LEFT JOIN creator_profiles cp
      ON cp.identity_id = i.id AND i.identity_type = 'creator'
    WHERE i.id = ?
  `),
  findCreatorProfileByUserId: db.prepare(`
    SELECT identity_id, user_id, business_name, category, profile_photo,
           bio, hourly_rate, accept_bookings, gear, message_policy, created_at,
           available, available_until
    FROM creator_profiles WHERE user_id = ?
  `),
  findCreatorProfileByIdentityId: db.prepare(`
    SELECT identity_id, user_id, business_name, category, profile_photo,
           bio, hourly_rate, accept_bookings, gear, message_policy, created_at,
           available, available_until
    FROM creator_profiles WHERE identity_id = ?
  `),
  setCreatorAvailability: db.prepare(`
    UPDATE creator_profiles
    SET available = ?, available_until = ?
    WHERE user_id = ?
  `),
  findExpiredCreatorAvailability: db.prepare(`
    SELECT user_id
    FROM creator_profiles
    WHERE available = 1 AND (available_until IS NULL OR available_until <= ?)
  `),
  expireCreatorAvailability: db.prepare(`
    UPDATE creator_profiles
    SET available = 0, available_until = NULL
    WHERE available = 1 AND (available_until IS NULL OR available_until <= ?)
  `),
  isCreatorBusinessNameAvailable: db.prepare(`
    SELECT 1 FROM creator_profiles
    WHERE business_name_key = @business_name_key AND user_id <> @user_id
    LIMIT 1
  `),
  insertIdentity: db.prepare(`
    INSERT INTO profile_identities (account_id, identity_type)
    VALUES (?, ?)
  `),
  insertCreatorProfile: db.prepare(`
    INSERT INTO creator_profiles (
      identity_id, user_id, business_name, business_name_key,
      profile_photo, category, bio, hourly_rate, accept_bookings, gear
    )
    VALUES (
      @identity_id, @user_id, @business_name, @business_name_key,
      @profile_photo, @category, @bio, @hourly_rate, @accept_bookings, @gear
    )
  `),
  updateCreatorProfile: db.prepare(`
    UPDATE creator_profiles
    SET business_name = @business_name,
        business_name_key = @business_name_key,
        profile_photo = @profile_photo,
        category = @category,
        bio = @bio,
        hourly_rate = @hourly_rate,
        accept_bookings = @accept_bookings,
        gear = @gear
    WHERE user_id = @user_id
  `),
  updateCreatorBookingAcceptance: db.prepare(`
    UPDATE creator_profiles
    SET accept_bookings = ?
    WHERE user_id = ?
  `),
  setSessionIdentity: db.prepare(`
    UPDATE sessions
    SET active_identity_id = ?
    WHERE id = ? AND user_id = ?
  `),
  findIdentityForAccount: db.prepare(`
    SELECT id, account_id, identity_type
    FROM profile_identities
    WHERE id = ? AND account_id = ?
  `),
  findSessionIdentityType: db.prepare(`
    SELECT profile_identities.id AS identity_id, profile_identities.identity_type
    FROM sessions
    JOIN profile_identities ON profile_identities.id = sessions.active_identity_id
    WHERE sessions.id = ? AND sessions.user_id = ?
  `),
  requireCreatorAvailabilityToggle: db.prepare(`
    INSERT INTO creator_location_controls (user_id, require_availability_toggle)
    VALUES (?, 1)
    ON CONFLICT(user_id) DO UPDATE SET require_availability_toggle = 1
  `),
  setCreatorAvailabilityToggleRequired: db.prepare(`
    INSERT INTO creator_location_controls (user_id, require_availability_toggle)
    VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      require_availability_toggle = excluded.require_availability_toggle
  `),
  creatorAvailabilityToggleRequired: db.prepare(`
    SELECT require_availability_toggle
    FROM creator_location_controls WHERE user_id = ?
  `),
  updateCreatorRole: db.prepare(`
    UPDATE users SET role = 'photographer'
    WHERE id = ? AND role <> 'admin'
  `),
  insertPost: db.prepare(`
    INSERT INTO posts (
      owner_id, identity_id, identity_type, photo_filename, caption, preset, visibility
    )
    VALUES (
      @owner_id, @identity_id, @identity_type, @photo_filename, @caption, @preset, @visibility
    )
  `),
  getPostInteractionSummary: db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM post_likes l
       JOIN profile_identities actor ON actor.id = l.actor_identity_id
       WHERE l.post_id = p.id
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = @viewer_id AND b.blocked_id = actor.account_id)
              OR (b.blocker_id = actor.account_id AND b.blocked_id = @viewer_id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM account_suspensions s
           WHERE s.user_id = actor.account_id AND s.status = 'active'
             AND (s.ends_at IS NULL OR s.ends_at > @now)
         )) AS like_count,
      EXISTS (
        SELECT 1 FROM post_likes l
        WHERE l.post_id = p.id AND l.actor_identity_id = @identity_id
      ) AS viewer_liked,
      (SELECT COUNT(*) FROM post_comments c
       JOIN profile_identities actor ON actor.id = c.actor_identity_id
       WHERE c.post_id = p.id
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = @viewer_id AND b.blocked_id = actor.account_id)
              OR (b.blocker_id = actor.account_id AND b.blocked_id = @viewer_id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM account_suspensions s
           WHERE s.user_id = actor.account_id AND s.status = 'active'
             AND (s.ends_at IS NULL OR s.ends_at > @now)
         )) AS comment_count
    FROM posts p
    WHERE p.id = @post_id
  `),
  insertPostLike: db.prepare(`
    INSERT OR IGNORE INTO post_likes (post_id, actor_identity_id, actor_identity_type)
    VALUES (@post_id, @identity_id, @identity_type)
  `),
  deletePostLike: db.prepare(`
    DELETE FROM post_likes WHERE post_id = ? AND actor_identity_id = ?
  `),
  listPostComments: db.prepare(`
    SELECT c.id, c.post_id, c.actor_identity_id, c.actor_identity_type,
           c.body, c.created_at, c.parent_comment_id, c.pinned_at,
           actor.account_id, p.owner_id AS post_owner_id,
           (SELECT COUNT(*) FROM post_comment_likes l
            WHERE l.comment_id = c.id) AS like_count,
           EXISTS(
             SELECT 1 FROM post_comment_likes l
             WHERE l.comment_id = c.id AND l.account_id = @viewer_id
           ) AS viewer_liked
    FROM post_comments c
    JOIN profile_identities actor ON actor.id = c.actor_identity_id
    JOIN posts p ON p.id = c.post_id
    WHERE c.post_id = @post_id
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = @viewer_id AND b.blocked_id = actor.account_id)
           OR (b.blocker_id = actor.account_id AND b.blocked_id = @viewer_id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = actor.account_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > @now)
      )
    ORDER BY c.created_at, c.id
    LIMIT 100
  `),
  insertPostComment: db.prepare(`
    INSERT INTO post_comments (
      post_id, actor_identity_id, actor_identity_type, body, parent_comment_id
    )
    VALUES (@post_id, @identity_id, @identity_type, @body, @parent_comment_id)
  `),
  findPostComment: db.prepare(`
    SELECT c.id, c.post_id, c.actor_identity_id, c.actor_identity_type,
           c.body, c.created_at, c.parent_comment_id, c.pinned_at,
           actor.account_id AS comment_owner_id,
           p.owner_id AS post_owner_id, p.caption AS post_caption,
           p.photo_filename, p.removed_at AS post_removed_at
    FROM post_comments c
    JOIN profile_identities actor ON actor.id = c.actor_identity_id
    JOIN posts p ON p.id = c.post_id
    WHERE c.id = ?
  `),
  deletePostCommentForAccount: db.prepare(`
    DELETE FROM post_comments
    WHERE id = ? AND actor_identity_id IN (
      SELECT id FROM profile_identities WHERE account_id = ?
    )
  `),
  deletePostComment: db.prepare('DELETE FROM post_comments WHERE id = ?'),
  deletePostCommentReplies: db.prepare(
    'DELETE FROM post_comments WHERE parent_comment_id = ?',
  ),
  insertPostCommentLike: db.prepare(`
    INSERT OR IGNORE INTO post_comment_likes (comment_id, account_id, created_at)
    VALUES (?, ?, ?)
  `),
  deletePostCommentLike: db.prepare(`
    DELETE FROM post_comment_likes WHERE comment_id = ? AND account_id = ?
  `),
  countPostCommentLikes: db.prepare(`
    SELECT COUNT(*) AS count FROM post_comment_likes WHERE comment_id = ?
  `),
  pinPostComment: db.prepare(`
    UPDATE post_comments SET pinned_at = ? WHERE id = ?
  `),
  unpinPostComments: db.prepare(`
    UPDATE post_comments SET pinned_at = NULL
    WHERE post_id = ? AND pinned_at IS NOT NULL
  `),
  insertCampusEvent: db.prepare(`
    INSERT INTO campus_events (
      owner_id, identity_id, identity_type, title, details, starts_at, venue, created_at
    )
    VALUES (
      @owner_id, @identity_id, @identity_type, @title, @details, @starts_at, @venue, @created_at
    )
  `),
  findCampusEvent: db.prepare(`
    SELECT id, owner_id, identity_id, identity_type, title, details, starts_at, venue, created_at
    FROM campus_events WHERE id = ?
  `),
  listCampusEvents: db.prepare(`
    SELECT e.id, e.owner_id, e.identity_id, e.identity_type, e.title, e.details,
           e.starts_at, e.venue, e.created_at,
           (SELECT COUNT(*) FROM campus_event_rsvps r
            WHERE r.event_id = e.id) AS going_count,
           EXISTS (
             SELECT 1 FROM campus_event_rsvps r
             WHERE r.event_id = e.id AND r.account_id = @viewer_id
           ) AS viewer_going
    FROM campus_events e
    WHERE NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = e.owner_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > @now)
      )
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = @viewer_id AND b.blocked_id = e.owner_id)
           OR (b.blocker_id = e.owner_id AND b.blocked_id = @viewer_id)
      )
      AND (@identity_type IS NULL OR e.identity_type = @identity_type)
    ORDER BY e.created_at DESC, e.id DESC
    LIMIT @limit
  `),
  insertEventRsvp: db.prepare(`
    INSERT OR IGNORE INTO campus_event_rsvps (event_id, account_id, created_at)
    VALUES (@event_id, @account_id, @created_at)
  `),
  deleteEventRsvp: db.prepare(`
    DELETE FROM campus_event_rsvps WHERE event_id = ? AND account_id = ?
  `),
  insertFeedPoll: db.prepare(`
    INSERT INTO feed_polls (
      owner_id, identity_id, identity_type, question, closes_at, created_at
    )
    VALUES (
      @owner_id, @identity_id, @identity_type, @question, @closes_at, @created_at
    )
  `),
  insertFeedPollOption: db.prepare(`
    INSERT INTO feed_poll_options (poll_id, label, position)
    VALUES (@poll_id, @label, @position)
  `),
  findFeedPoll: db.prepare(`
    SELECT id, owner_id, identity_id, identity_type, question, closes_at, created_at
    FROM feed_polls WHERE id = ?
  `),
  listFeedPolls: db.prepare(`
    SELECT p.id, p.owner_id, p.identity_id, p.identity_type, p.question,
           p.closes_at, p.created_at,
           (SELECT option_id FROM feed_poll_votes v
            WHERE v.poll_id = p.id AND v.account_id = @viewer_id) AS viewer_vote
    FROM feed_polls p
    WHERE NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = p.owner_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > @now)
      )
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = @viewer_id AND b.blocked_id = p.owner_id)
           OR (b.blocker_id = p.owner_id AND b.blocked_id = @viewer_id)
      )
      AND (@identity_type IS NULL OR p.identity_type = @identity_type)
    ORDER BY p.created_at DESC, p.id DESC
    LIMIT @limit
  `),
  listFeedPollOptions: db.prepare(`
    SELECT o.id, o.label, o.position,
           (SELECT COUNT(*) FROM feed_poll_votes v
            WHERE v.poll_id = o.poll_id AND v.option_id = o.id) AS vote_count
    FROM feed_poll_options o
    WHERE o.poll_id = ?
    ORDER BY o.position, o.id
  `),
  findFeedPollOption: db.prepare(`
    SELECT id, poll_id FROM feed_poll_options WHERE id = ? AND poll_id = ?
  `),
  upsertFeedPollVote: db.prepare(`
    INSERT INTO feed_poll_votes (poll_id, option_id, account_id, created_at)
    VALUES (@poll_id, @option_id, @account_id, @created_at)
    ON CONFLICT(poll_id, account_id) DO UPDATE SET
      option_id = excluded.option_id,
      created_at = excluded.created_at
  `),
  insertMessage: db.prepare(`
    INSERT INTO messages (
      from_user_id, from_identity_id, sender_name,
      to_user_id, to_identity_id, recipient_name,
      text, image_url, ai_match, reply_to_id, created_at
    )
    VALUES (
      @from_user_id, @from_identity_id, @sender_name,
      @to_user_id, @to_identity_id, @recipient_name,
      @text, @image_url, @ai_match, @reply_to_id, @created_at
    )
  `),
  findMessageById: db.prepare(`
    SELECT id, from_user_id, from_identity_id, sender_name,
           to_user_id, to_identity_id, recipient_name,
           text, image_url, ai_match, reply_to_id, created_at,
           reactions_json, deleted_for_json
    FROM messages WHERE id = ?
  `),
  updateMessageText: db.prepare(`
    UPDATE messages SET text = ? WHERE id = ?
  `),
  updateMessageReactionsJson: db.prepare(`
    UPDATE messages SET reactions_json = ? WHERE id = ?
  `),
  updateMessageDeletedForJson: db.prepare(`
    UPDATE messages SET deleted_for_json = ? WHERE id = ?
  `),
  listMessagesForUser: db.prepare(`
    SELECT id, from_user_id, from_identity_id, sender_name,
           to_user_id, to_identity_id, recipient_name,
           text, image_url, ai_match, reply_to_id, created_at,
           reactions_json, deleted_for_json
    FROM messages
    WHERE (from_user_id = ? OR to_user_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks
        WHERE (blocker_id = messages.from_user_id AND blocked_id = messages.to_user_id)
           OR (blocker_id = messages.to_user_id AND blocked_id = messages.from_user_id)
      )
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `),
  listMessagesBetween: db.prepare(`
    SELECT id, from_user_id, from_identity_id, sender_name,
           to_user_id, to_identity_id, recipient_name,
           text, image_url, ai_match, reply_to_id, created_at,
           reactions_json, deleted_for_json
    FROM messages
    WHERE (
      (from_user_id = @first_user_id AND to_user_id = @second_user_id)
       OR (from_user_id = @second_user_id AND to_user_id = @first_user_id)
    )
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks
        WHERE (blocker_id = messages.from_user_id AND blocked_id = messages.to_user_id)
           OR (blocker_id = messages.to_user_id AND blocked_id = messages.from_user_id)
      )
    ORDER BY created_at DESC, id DESC
    LIMIT @limit
  `),
  listAiMatchMessages: db.prepare(`
    SELECT id, from_user_id, from_identity_id, sender_name,
           to_user_id, to_identity_id, recipient_name,
           text, image_url, ai_match, reply_to_id, created_at
    FROM messages
    WHERE to_user_id = ? AND ai_match = 1 AND image_url IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks
        WHERE (blocker_id = messages.from_user_id AND blocked_id = messages.to_user_id)
           OR (blocker_id = messages.to_user_id AND blocked_id = messages.from_user_id)
      )
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `),
  findAiMatchMessage: db.prepare(`
    SELECT id FROM messages
    WHERE to_user_id = ? AND ai_match = 1 AND image_url = ?
    LIMIT 1
  `),
  hasMessageWithImageForUser: db.prepare(`
    SELECT 1 FROM messages
    WHERE image_url = ? AND (from_user_id = ? OR to_user_id = ?)
    LIMIT 1
  `),
  listMessagesWithImageForUser: db.prepare(`
    SELECT from_user_id, to_user_id
    FROM messages
    WHERE image_url = ? AND (from_user_id = ? OR to_user_id = ?)
  `),
  listAdjacentMessages: db.prepare(`
    SELECT id, from_user_id, from_identity_id, sender_name,
           to_user_id, to_identity_id, recipient_name,
           text, image_url, ai_match, reply_to_id, created_at
    FROM messages
    WHERE (
      from_user_id = @from_user_id AND to_user_id = @to_user_id
    ) OR (
      from_user_id = @to_user_id AND to_user_id = @from_user_id
    )
    ORDER BY created_at ASC, id ASC
  `),
  deleteAiMatchMessagesForUser: db.prepare(`
    DELETE FROM messages WHERE to_user_id = ? AND ai_match = 1
  `),
  findStaleFaceConsentUsers: db.prepare(`
    SELECT id FROM users
    WHERE face_match_opt_in = 1
      AND (face_match_consent_version IS NULL OR face_match_consent_version <> ?)
      AND (face_match_consent_at IS NULL OR face_match_consent_at <= ?)
  `),
  clearStaleFaceReference: db.prepare(`
    UPDATE users
    SET face_id = '', face_reference_updated_at = NULL
    WHERE id = ? AND face_id <> ''
  `),
  deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?'),
  insertCreatorPhoto: db.prepare(`
    INSERT INTO creator_photos (file_name, owner_id, identity_id, created_at)
    VALUES (@file_name, @owner_id, @identity_id, @created_at)
  `),
  findCreatorPhotoByFileName: db.prepare(`
    SELECT id, file_name, owner_id, identity_id, created_at
    FROM creator_photos WHERE file_name = ?
  `),
  listCreatorPhotosForOwner: db.prepare(`
    SELECT id, file_name, owner_id, identity_id, created_at
    FROM creator_photos
    WHERE owner_id = ?
    ORDER BY created_at DESC, id DESC
  `),
  listCreatorPhotosWithProfiles: db.prepare(`
    SELECT photos.id, photos.file_name, photos.owner_id, photos.identity_id,
           photos.created_at, profiles.business_name, profiles.category
    FROM creator_photos AS photos
    JOIN creator_profiles AS profiles ON profiles.identity_id = photos.identity_id
    ORDER BY photos.created_at ASC, photos.id ASC
  `),
  deleteCreatorPhoto: db.prepare('DELETE FROM creator_photos WHERE file_name = ?'),
  insertChatUpload: db.prepare(`
    INSERT INTO chat_uploads (file_name, owner_id, created_at)
    VALUES (@file_name, @owner_id, @created_at)
  `),
  findChatUploadByFileName: db.prepare(`
    SELECT file_name, owner_id, created_at
    FROM chat_uploads WHERE file_name = ?
  `),
  deleteChatUpload: db.prepare('DELETE FROM chat_uploads WHERE file_name = ?'),
  findPostById: db.prepare(`
    SELECT id, owner_id, identity_id, identity_type, photo_filename, caption, preset, visibility, created_at,
           removed_at, removed_reason, removed_file_purged_at
    FROM posts
    WHERE id = ?
  `),
  listPosts: db.prepare(`
    SELECT id, identity_id, identity_type, photo_filename, caption, preset, created_at
    FROM posts
    WHERE removed_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = posts.owner_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > ?)
      )
      AND (? IS NULL OR NOT EXISTS (
        SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = ? AND b.blocked_id = posts.owner_id)
           OR (b.blocker_id = posts.owner_id AND b.blocked_id = ?)
      ))
      AND (? IS NULL OR posts.identity_type = ?)
      AND (posts.visibility = 'public' OR posts.owner_id = ? OR EXISTS (
        SELECT 1 FROM pairing_tokens pt
        WHERE pt.creator_user_id = posts.owner_id AND pt.student_user_id = ?
          AND pt.claimed_at IS NOT NULL AND pt.revoked_at IS NULL
      ))
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `),
  insertPairingToken: db.prepare(`
    INSERT INTO pairing_tokens (creator_user_id, student_user_id, booking_id, token_hash, code_hash, created_at, expires_at)
    VALUES (@creator_user_id, @student_user_id, @booking_id, @token_hash, @code_hash, @created_at, @expires_at)
  `),
  revokePendingManualPairings: db.prepare(`
    UPDATE pairing_tokens SET revoked_at = ?
    WHERE creator_user_id = ? AND booking_id IS NULL AND claimed_at IS NULL AND revoked_at IS NULL
  `),
  revokePendingPairingForBooking: db.prepare(`
    UPDATE pairing_tokens SET revoked_at = ?
    WHERE booking_id = ? AND claimed_at IS NULL AND revoked_at IS NULL
  `),
  findPairingByBookingId: db.prepare(`
    SELECT * FROM pairing_tokens
    WHERE booking_id = ? AND revoked_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `),
  revokePairing: db.prepare(`
    UPDATE pairing_tokens SET revoked_at = ?
    WHERE id = ? AND creator_user_id = ? AND revoked_at IS NULL
  `),
  findPairingByTokenHash: db.prepare(
    'SELECT * FROM pairing_tokens WHERE token_hash = ?',
  ),
  findPairingByCodeHash: db.prepare(`
    SELECT * FROM pairing_tokens
    WHERE code_hash = ? AND claimed_at IS NULL AND revoked_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `),
  findPairingById: db.prepare('SELECT * FROM pairing_tokens WHERE id = ?'),
  findActivePairingForCreator: db.prepare(`
    SELECT * FROM pairing_tokens
    WHERE creator_user_id = ? AND revoked_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `),
  claimPairing: db.prepare(`
    UPDATE pairing_tokens SET student_user_id = ?, claimed_at = ?
    WHERE id = ? AND claimed_at IS NULL AND revoked_at IS NULL AND expires_at > ?
  `),
  hasClaimedPairing: db.prepare(`
    SELECT 1 FROM pairing_tokens
    WHERE creator_user_id = ? AND student_user_id = ?
      AND claimed_at IS NOT NULL AND revoked_at IS NULL
    LIMIT 1
  `),
  listPairedPosts: db.prepare(`
    SELECT id, identity_id, identity_type, photo_filename, caption, preset, created_at
    FROM posts
    WHERE owner_id = ? AND visibility = 'paired' AND removed_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = posts.owner_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > ?)
      )
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `),
  listPostsForIdentity: db.prepare(`
    SELECT id, identity_id, identity_type, photo_filename, caption, preset, created_at
    FROM posts
    WHERE identity_id = ? AND removed_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        WHERE s.user_id = posts.owner_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > ?)
      )
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `),
  countPostsForIdentity: db.prepare(`
    SELECT COUNT(*) AS count FROM posts
    WHERE identity_id = ? AND removed_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM account_suspensions s
        JOIN profile_identities i ON i.account_id = s.user_id
        WHERE i.id = posts.identity_id AND s.status = 'active'
          AND (s.ends_at IS NULL OR s.ends_at > ?)
      )
  `),
  getProfilePostCounts: db.prepare(`
    SELECT i.identity_type, COUNT(p.id) AS count
    FROM profile_identities i
    LEFT JOIN posts p ON p.identity_id = i.id
    WHERE i.account_id = ?
    GROUP BY i.identity_type
  `),
  deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
  deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  setReferenceImage: db.prepare(`
    UPDATE users
    SET face_id = @reference_image,
        face_reference_updated_at = @updated_at
    WHERE id = @id
  `),
  getReferenceImage: db.prepare('SELECT face_id AS reference_image FROM users WHERE id = ?'),
  listClientsWithReferenceImage: db.prepare(`
    SELECT id, username, spot, face_id AS reference_image
    FROM users
    WHERE role = 'client' AND email_verified = 1
      AND face_match_opt_in = 1 AND face_id <> ''
      AND face_match_consent_version = ?
    ORDER BY id
    LIMIT ?
  `),
  insertBooking: db.prepare(`
    INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details, amount_minor, platform_fee_minor, creator_net_minor, payment_status, payment_reference)
    VALUES (@client_id, @photographer_id, @event_date, @event_time, @details, @amount_minor, @platform_fee_minor, @creator_net_minor, @payment_status, @payment_reference)
  `),
  findBookingById: db.prepare(`
    SELECT id, client_id, photographer_id, event_date, event_time, details,
           status, completed_at, created_at, payment_status, paid_at
    FROM bookings
    WHERE id = ?
  `),
  findPendingBookingByClientAndPhotographer: db.prepare(`
    SELECT id FROM bookings
    WHERE client_id = ? AND photographer_id = ? AND status = 'pending'
      AND completed_at IS NULL
    LIMIT 1
  `),
  findAcceptedBookingByClientAndPhotographer: db.prepare(`
    SELECT id, client_id, photographer_id, event_date, event_time, details,
           status, completed_at, created_at, payment_status, paid_at
    FROM bookings
    WHERE client_id = ? AND photographer_id = ? AND status = 'accepted'
      AND completed_at IS NULL
    LIMIT 1
  `),
  markBookingPaid: db.prepare(`
    UPDATE bookings SET payment_status = 'paid', paid_at = @paid_at
    WHERE id = @id AND client_id = @client_id AND payment_status = 'unpaid'
  `),
  listBookingsForPhotographer: db.prepare(`
    SELECT b.id, b.client_id, b.photographer_id, b.event_date, b.event_time,
           b.details, b.status, b.completed_at, b.created_at, b.payment_status, b.paid_at,
           c.spot AS client_spot, c.username AS client_username
    FROM bookings b
    JOIN users c ON c.id = b.client_id
    WHERE b.photographer_id = ?
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT 100
  `),
  listBookingsForClient: db.prepare(`
    SELECT b.id, b.client_id, b.photographer_id, b.event_date, b.event_time,
           b.details, b.status, b.completed_at, b.created_at, b.payment_status, b.paid_at,
           COALESCE(cp.business_name, p.spot) AS photographer_spot,
           p.username AS photographer_username
    FROM bookings b
    JOIN users p ON p.id = b.photographer_id
    LEFT JOIN creator_profiles cp ON cp.user_id = p.id
    WHERE b.client_id = ?
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT 100
  `),
  updateBookingStatus: db.prepare(`
    UPDATE bookings
    SET status = @status
    WHERE id = @id AND photographer_id = @photographer_id AND status = 'pending'
  `),
  completeBooking: db.prepare(`
    UPDATE bookings
    SET completed_at = @completed_at
    WHERE id = @id AND photographer_id = @photographer_id
      AND status = 'accepted' AND completed_at IS NULL
  `),
  isAccountSuspended: db.prepare(`
    SELECT 1 FROM account_suspensions
    WHERE user_id = ? AND status = 'active'
      AND (ends_at IS NULL OR ends_at > ?)
    LIMIT 1
  `),
  expireAccountSuspensions: db.prepare(`
    UPDATE account_suspensions SET status = 'expired'
    WHERE status = 'active' AND ends_at IS NOT NULL AND ends_at <= ?
  `),
  expireAccountSuspensionForUser: db.prepare(`
    UPDATE account_suspensions SET status = 'expired'
    WHERE user_id = ? AND status = 'active'
      AND ends_at IS NOT NULL AND ends_at <= ?
  `),
  findSessionUserId: db.prepare('SELECT user_id FROM sessions WHERE id = ?'),
  insertUserReport: db.prepare(`
    INSERT OR IGNORE INTO user_reports (
      reporter_id, reporter_display_name, target_type, target_id,
      target_user_id, target_display_name, reason, note, snapshot_json,
      evidence_path, created_at, snapshot_expires_at
    )
    VALUES (
      @reporter_id, @reporter_display_name, @target_type, @target_id,
      @target_user_id, @target_display_name, @reason, @note, @snapshot_json,
      @evidence_path, @created_at, @snapshot_expires_at
    )
  `),
  findUserReport: db.prepare(`
    SELECT id, reporter_id, reporter_display_name, target_type, target_id,
           target_user_id, target_display_name, reason, note, status,
           snapshot_json, evidence_path, created_at, handled_by, handled_at,
           resolution_note, resolved_at, snapshot_expires_at, snapshot_purged_at
    FROM user_reports WHERE id = ?
  `),
  findDuplicateUserReport: db.prepare(`
    SELECT id FROM user_reports
    WHERE reporter_id = ? AND target_type = ? AND target_id = ?
  `),
  listUserReports: db.prepare(`
    SELECT id, reporter_id, reporter_display_name, target_type, target_id,
           target_user_id, target_display_name, reason, status, created_at,
           handled_by, handled_at
    FROM user_reports
    WHERE (? IS NULL OR status = ?) AND (? IS NULL OR reason = ?)
    ORDER BY created_at DESC, id DESC
    LIMIT 200
  `),
  updateUserReportAction: db.prepare(`
    UPDATE user_reports
    SET status = @status, handled_by = @handled_by, handled_at = @handled_at,
        resolution_note = @resolution_note, resolved_at = @resolved_at,
        snapshot_expires_at = @snapshot_expires_at,
        removed_file_path = @removed_file_path
    WHERE id = @id AND status IN ('open', 'escalated')
  `),
  insertModerationAudit: db.prepare(`
    INSERT INTO moderation_audit_log (
      admin_id, report_id, action, target_type, target_id, reason, created_at
    )
    VALUES (
      @admin_id, @report_id, @action, @target_type, @target_id, @reason, @created_at
    )
  `),
  listModerationAudit: db.prepare(`
    SELECT log.id, log.admin_id, log.report_id, users.username AS admin_display_name,
           log.action, log.target_type, log.target_id, log.reason, log.created_at
    FROM moderation_audit_log AS log
    LEFT JOIN users ON users.id = log.admin_id
    ORDER BY log.created_at DESC, log.id DESC
    LIMIT 200
  `),
  insertAccountSuspension: db.prepare(`
    INSERT INTO account_suspensions (
      user_id, suspended_by, reason, suspended_at, ends_at, status
    )
    VALUES (@user_id, @suspended_by, @reason, @suspended_at, @ends_at, 'active')
  `),
  findActiveAccountSuspension: db.prepare(`
    SELECT id, user_id, suspended_by, reason, suspended_at, ends_at, status
    FROM account_suspensions
    WHERE user_id = ? AND status = 'active'
      AND (ends_at IS NULL OR ends_at > ?)
    ORDER BY suspended_at DESC, id DESC
    LIMIT 1
  `),
  updateAccountSuspensionStatus: db.prepare(`
    UPDATE account_suspensions
    SET status = @status, unsuspended_by = @unsuspended_by, unsuspended_at = @unsuspended_at
    WHERE id = @id AND status = 'active'
  `),
  softRemovePost: db.prepare(`
    UPDATE posts
    SET removed_at = ?, removed_reason = ?
    WHERE id = ? AND removed_at IS NULL
  `),
  listExpiredReportSnapshots: db.prepare(`
    SELECT id, evidence_path FROM user_reports
    WHERE snapshot_expires_at IS NOT NULL AND snapshot_expires_at <= ?
      AND snapshot_json IS NOT NULL
    ORDER BY id
  `),
  listRetainedModerationFiles: db.prepare(`
    SELECT id, removed_file_path FROM user_reports
    WHERE removed_file_path IS NOT NULL
      AND (snapshot_expires_at IS NULL OR snapshot_expires_at > ?)
    ORDER BY id
  `),
  listExpiredModerationFiles: db.prepare(`
    SELECT id, removed_file_path FROM user_reports
    WHERE removed_file_path IS NOT NULL
      AND snapshot_expires_at IS NOT NULL AND snapshot_expires_at <= ?
    ORDER BY id
  `),
  clearRemovedModerationFile: db.prepare(`
    UPDATE user_reports SET removed_file_path = NULL
    WHERE id = ? AND removed_file_path IS NOT NULL
  `),
  purgeReportSnapshot: db.prepare(`
    UPDATE user_reports
    SET snapshot_json = NULL, note = NULL, evidence_path = NULL,
        snapshot_purged_at = ?
    WHERE id = ? AND snapshot_json IS NOT NULL
  `),
  listExpiredRemovedPostFiles: db.prepare(`
    SELECT id, photo_filename FROM posts
    WHERE removed_at IS NOT NULL AND removed_at <= ? AND removed_file_purged_at IS NULL
    ORDER BY id
  `),
  markRemovedPostFilePurged: db.prepare(`
    UPDATE posts SET removed_file_purged_at = ?
    WHERE id = ? AND removed_file_purged_at IS NULL
  `),
  deleteOldModerationAudit: db.prepare(`
    DELETE FROM moderation_audit_log WHERE created_at <= ?
  `),
  deleteExpiredPasswordResetTokens: db.prepare(`
    DELETE FROM password_reset_tokens WHERE expires_at <= ?
  `),
  deleteExpiredEmailVerificationCodes: db.prepare(`
    DELETE FROM email_verification_codes WHERE expires_at <= ?
  `),
  upsertAccountExportGrant: db.prepare(`
    INSERT INTO account_export_grants (user_id, expires_at)
    VALUES (@user_id, @expires_at)
    ON CONFLICT(user_id) DO UPDATE SET expires_at = excluded.expires_at
  `),
  findAccountExportGrant: db.prepare(`
    SELECT expires_at FROM account_export_grants WHERE user_id = ?
  `),
  deleteAccountExportGrant: db.prepare(`
    DELETE FROM account_export_grants WHERE user_id = ?
  `),
  findOwnProfileForExport: db.prepare(`
    SELECT id, username, email, email_verified, role, spot, phone, bio, verified,
           allow_gemini, hourly_rate, accept_bookings, face_match_opt_in,
           profile_photo, age_confirmed_at, privacy_policy_accepted_at,
           privacy_policy_version, created_at
    FROM users WHERE id = ?
  `),
  listOwnPostsForExport: db.prepare(`
    SELECT id, caption, preset, photo_filename, created_at, removed_at
    FROM posts WHERE owner_id = ? ORDER BY created_at, id
  `),
  listOwnCommentsForExport: db.prepare(`
    SELECT c.id, c.post_id, c.body, c.created_at
    FROM post_comments c
    JOIN profile_identities i ON i.id = c.actor_identity_id
    WHERE i.account_id = ?
    ORDER BY c.created_at, c.id
  `),
  listOwnLikesForExport: db.prepare(`
    SELECT l.post_id, l.created_at
    FROM post_likes l
    JOIN profile_identities i ON i.id = l.actor_identity_id
    WHERE i.account_id = ?
    ORDER BY l.created_at, l.post_id
  `),
  listBookingsForExport: db.prepare(`
    SELECT id,
           CASE WHEN client_id = ? THEN 'client' ELSE 'photographer' END AS role,
           event_date, event_time, details, status, completed_at, created_at
    FROM bookings
    WHERE client_id = ? OR photographer_id = ?
    ORDER BY created_at, id
  `),
  listAcceptedFriendUsernamesForExport: db.prepare(`
    SELECT u.username
    FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.user_low_id = ? THEN f.user_high_id ELSE f.user_low_id END
    WHERE (f.user_low_id = ? OR f.user_high_id = ?) AND f.status = 'accepted'
    ORDER BY u.username
  `),
  listPendingFriendUsernamesForExport: db.prepare(`
    SELECT u.username,
           CASE WHEN f.requester_id = ? THEN 'outgoing' ELSE 'incoming' END AS direction
    FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.user_low_id = ? THEN f.user_high_id ELSE f.user_low_id END
    WHERE (f.user_low_id = ? OR f.user_high_id = ?) AND f.status = 'pending'
    ORDER BY u.username
  `),
  listBlockedUsernamesForExport: db.prepare(`
    SELECT u.username
    FROM user_blocks b
    JOIN users u ON u.id = b.blocked_id
    WHERE b.blocker_id = ?
    ORDER BY u.username
  `),
  listSentMessagesForExport: db.prepare(`
    SELECT id, to_user_id, text, image_url, ai_match, created_at
    FROM messages WHERE from_user_id = ?
    ORDER BY created_at, id
  `),
};

// Statements that touch payment/feature-flag tables are only prepared when
// the matching environment gate is on. While off, none of these tables need
// to exist and no statement referencing them is compiled at module load.
if (DRIVE_ENABLED) {
  Object.assign(statements, {
    listDriveItems: db.prepare(`
      SELECT id, owner_id, identity_id, file_name, folder, exif_stripped_at,
             face_match_eligible, published_at, created_at
      FROM creator_drive_items
      WHERE owner_id = ?
      ORDER BY created_at DESC, id DESC
    `),
    getDriveItem: db.prepare(`
      SELECT id, owner_id, identity_id, file_name, folder, exif_stripped_at,
             face_match_eligible, published_at, amount_minor, platform_fee_minor,
             creator_net_minor, payment_status, payment_reference, created_at
      FROM creator_drive_items
      WHERE id = ?
    `),
    insertDriveItem: db.prepare(`
      INSERT INTO creator_drive_items (owner_id, identity_id, file_name, folder, exif_stripped_at, face_match_eligible, published_at)
      VALUES (@owner_id, @identity_id, @file_name, @folder, @exif_stripped_at, @face_match_eligible, @published_at)
    `),
    publishDriveItem: db.prepare(`
      UPDATE creator_drive_items SET published_at = @published_at WHERE id = @id
    `),
    setFaceMatchEligible: db.prepare(`
      UPDATE creator_drive_items SET face_match_eligible = @eligible WHERE id = @id
    `),
  });
}

if (FEATURE_FLAGS_SCHEMA_ENABLED) {
  Object.assign(statements, {
    getFeatureFlag: db.prepare(`
      SELECT name, enabled, updated_at, updated_by
      FROM feature_flags
      WHERE name = ?
    `),
    setFeatureFlag: db.prepare(`
      INSERT INTO feature_flags (name, enabled, updated_at, updated_by)
      VALUES (@name, @enabled, @updated_at, @updated_by)
      ON CONFLICT (name) DO UPDATE SET
        enabled = excluded.enabled,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `),
    listFeatureFlags: db.prepare(`
      SELECT name, enabled, updated_at, updated_by
      FROM feature_flags
      ORDER BY name
    `),
  });
}

if (PAYMENTS_ENABLED) {
  Object.assign(statements, {
    insertReceipt: db.prepare(`
      INSERT INTO receipts (reference_id, user_id, creator_id, item_type, item_id, amount_minor, currency, payment_method, payment_status, paid_at, created_at)
      VALUES (@reference_id, @user_id, @creator_id, @item_type, @item_id, @amount_minor, @currency, @payment_method, @payment_status, @paid_at, @created_at)
    `),
    findReceiptByReferenceId: db.prepare(`
      SELECT * FROM receipts WHERE reference_id = ?
    `),
    updateReceiptStatus: db.prepare(`
      UPDATE receipts SET payment_status = @payment_status, paid_at = @paid_at WHERE reference_id = @reference_id
    `),
    listReceiptsForUser: db.prepare(`
      SELECT * FROM receipts WHERE user_id = ?
    `),
    insertCreatorLedger: db.prepare(`
      INSERT INTO creator_ledger (
        creator_id, receipt_id, reference_id, amount_minor,
        platform_fee_minor, creator_net_minor, status, created_at
      )
      VALUES (
        @creator_id, @receipt_id, @reference_id, @amount_minor,
        @platform_fee_minor, @creator_net_minor, @status, @created_at
      )
    `),
    listLedgerForCreator: db.prepare(`
      SELECT * FROM creator_ledger WHERE creator_id = ? ORDER BY created_at DESC
    `),
    settleLedgerEntry: db.prepare(`
      UPDATE creator_ledger SET status = 'settled' WHERE id = ?
    `),
    insertUnlockEntitlement: db.prepare(`
        INSERT OR REPLACE INTO unlock_entitlements (user_id, item_type, item_id, creator_id, paid_at, payment_reference)
        VALUES (@user_id, @item_type, @item_id, @creator_id, @paid_at, @payment_reference)
    `),
    getUnlockEntitlement: db.prepare(`
        SELECT paid_at, payment_reference FROM unlock_entitlements WHERE user_id = ? AND item_type = ? AND item_id = ? AND creator_id = ? AND paid_at IS NOT NULL
    `),
    getCreatorPhotoUnlockedBy: db.prepare(`
      SELECT unlockedBy FROM creator_photos WHERE file_name = ?
    `),
    setCreatorPhotoUnlockedBy: db.prepare(`
      UPDATE creator_photos SET unlockedBy = ? WHERE file_name = ?
    `),
    // Dispute statements
    insertDispute: db.prepare(`
      INSERT INTO disputes (receipt_id, opened_by, reason, status, opened_at, deadline_at)
      VALUES (@receipt_id, @opened_by, @reason, 'open', @opened_at, @deadline_at)
    `),
    findDispute: db.prepare(`SELECT * FROM disputes WHERE id = ?`),
    listDisputes: db.prepare(`
      SELECT d.id, d.receipt_id, d.opened_by, d.reason, d.status,
             d.opened_at, d.deadline_at, d.resolved_at, d.resolution_note,
             u.username AS opener_username
      FROM disputes d
      LEFT JOIN users u ON u.id = d.opened_by
      ORDER BY d.opened_at DESC
    `),
    listDisputesByStatus: db.prepare(`
      SELECT d.id, d.receipt_id, d.opened_by, d.reason, d.status,
             d.opened_at, d.deadline_at, d.resolved_at, d.resolution_note,
             u.username AS opener_username
      FROM disputes d
      LEFT JOIN users u ON u.id = d.opened_by
      WHERE d.status = ?
      ORDER BY d.opened_at DESC
    `),
    listDisputesByOpenedBy: db.prepare(`
      SELECT d.id, d.receipt_id, d.opened_by, d.reason, d.status,
             d.opened_at, d.deadline_at, d.resolved_at, d.resolution_note,
             u.username AS opener_username,
             r.payment_status AS receipt_status
      FROM disputes d
      LEFT JOIN users u ON u.id = d.opened_by
      LEFT JOIN receipts r ON r.id = d.receipt_id
      WHERE d.opened_by = ?
      ORDER BY d.opened_at DESC
    `),
    listDisputesByStatusAndOpenedBy: db.prepare(`
      SELECT d.id, d.receipt_id, d.opened_by, d.reason, d.status,
             d.opened_at, d.deadline_at, d.resolved_at, d.resolution_note,
             u.username AS opener_username,
             r.payment_status AS receipt_status
      FROM disputes d
      LEFT JOIN users u ON u.id = d.opened_by
      LEFT JOIN receipts r ON r.id = d.receipt_id
      WHERE d.status = ? AND d.opened_by = ?
      ORDER BY d.opened_at DESC
    `),
    updateDisputeStatus: db.prepare(`
      UPDATE disputes
      SET status = @status, resolution_note = @resolution_note, resolved_at = @resolved_at
      WHERE id = @id
    `),
    findLedgerByReceipt: db.prepare(`
      SELECT * FROM creator_ledger WHERE receipt_id = ?
    `),
    updateLedgerStatus: db.prepare(`
      UPDATE creator_ledger SET status = @status WHERE id = @id
    `),
  });
}

function mapMessage(row) {
  if (!row) return null;
  const senderIdentity = row.from_identity_id
    ? statements.findIdentityById.get(row.from_identity_id)
    : null;
  const recipientIdentity = row.to_identity_id
    ? statements.findIdentityById.get(row.to_identity_id)
    : null;
  const senderAccount = statements.findById.get(row.from_user_id);
  const recipientAccount = statements.findById.get(row.to_user_id);
  const liveName = (identity, account) => identity?.identity_type === 'creator'
    ? identity.business_name
    : account?.spot || account?.username || 'Gallery member';
  const senderName = liveName(senderIdentity, senderAccount);
  const recipientName = liveName(recipientIdentity, recipientAccount);
  return {
    id: row.id,
    fromId: row.from_user_id,
    fromIdentityId: row.from_identity_id,
    senderName,
    fromName: senderName,
    toId: row.to_user_id,
    toIdentityId: row.to_identity_id,
    toName: recipientName,
    text: row.text,
    ...(row.image_url ? { imageUrl: row.image_url } : {}),
    ...(row.ai_match === 1 ? { aiMatch: true } : {}),
    replyToId: row.reply_to_id || null,
    reactions: parseJsonArray(row.reactions_json).filter(
      (entry) => entry && typeof entry.emoji === 'string' &&
        Number.isSafeInteger(Number(entry.identityId)),
    ).map((entry) => ({
      emoji: entry.emoji,
      identityId: Number(entry.identityId),
    })),
    deletedFor: parseJsonArray(row.deleted_for_json)
      .map((id) => Number(id))
      .filter((id) => Number.isSafeInteger(id)),
    time: row.created_at,
  };
}

function parseJsonArray(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function insertMessage(message) {
  const result = statements.insertMessage.run({
    from_user_id: message.fromId,
    from_identity_id: message.fromIdentityId || null,
    sender_name: message.senderName || message.fromName || 'Gallery member',
    to_user_id: message.toId,
    to_identity_id: message.toIdentityId || null,
    recipient_name: message.toName || 'Gallery member',
    text: message.text || '',
    image_url: message.imageUrl || null,
    ai_match: message.aiMatch === true ? 1 : 0,
    reply_to_id: message.replyToId || null,
    created_at: message.time || Date.now(),
  });
  return mapMessage(statements.findMessageById.get(Number(result.lastInsertRowid)));
}

function listMessagesForUser(userId, limit = 5000) {
  return statements.listMessagesForUser.all(userId, userId, limit)
    .reverse()
    .map(mapMessage);
}

function listMessagesBetween(firstUserId, secondUserId, limit = 200) {
  return statements.listMessagesBetween.all({
    first_user_id: firstUserId,
    second_user_id: secondUserId,
    limit,
  }).reverse().map(mapMessage);
}

function listAiMatchMessages(userId, limit = 50) {
  return statements.listAiMatchMessages.all(userId, limit).reverse().map(mapMessage);
}

function listMessagesAround(messageId, radius = 2) {
  const target = statements.findMessageById.get(messageId);
  if (!target) return [];
  const conversation = statements.listAdjacentMessages.all({
    from_user_id: target.from_user_id,
    to_user_id: target.to_user_id,
  }).map(mapMessage);
  const index = conversation.findIndex((message) => message.id === target.id);
  return conversation.slice(Math.max(0, index - radius), index + radius + 1);
}

function findMessageById(messageId) {
  return mapMessage(statements.findMessageById.get(messageId));
}

function updateMessageText(messageId, text) {
  statements.updateMessageText.run(text, messageId);
  return findMessageById(messageId);
}

function toggleMessageReaction(messageId, identityId, emoji) {
  const current = findMessageById(messageId);
  if (!current) return null;
  const idNum = Number(identityId);
  const reactions = Array.isArray(current.reactions) ? current.reactions : [];
  const hadSame = reactions.some(
    (entry) => Number(entry.identityId) === idNum && entry.emoji === emoji,
  );
  const withoutUser = reactions.filter(
    (entry) => Number(entry.identityId) !== idNum,
  );
  const next = hadSame ? withoutUser : [...withoutUser, { emoji, identityId: idNum }];
  statements.updateMessageReactionsJson.run(JSON.stringify(next), messageId);
  return findMessageById(messageId);
}

function hideMessageForIdentity(messageId, identityId) {
  const current = findMessageById(messageId);
  if (!current) return null;
  const deletedFor = Array.isArray(current.deletedFor) ? [...current.deletedFor] : [];
  const idNum = Number(identityId);
  if (!deletedFor.includes(idNum)) deletedFor.push(idNum);
  statements.updateMessageDeletedForJson.run(JSON.stringify(deletedFor), messageId);
  return findMessageById(messageId);
}

function isMessageHiddenForIdentity(message, identityId) {
  if (!message || !Array.isArray(message.deletedFor)) return false;
  return message.deletedFor.includes(Number(identityId));
}

function hasMessageWithImageForUser(fileName, userId) {
  return Boolean(statements.hasMessageWithImageForUser.get(fileName, userId, userId));
}

function listMessagesWithImageForUser(fileName, userId) {
  return statements.listMessagesWithImageForUser.all(fileName, userId, userId)
    .map((message) => ({
      fromId: message.from_user_id,
      toId: message.to_user_id,
    }));
}

function listCreatorPhotosForOwner(ownerId) {
  return statements.listCreatorPhotosForOwner.all(ownerId);
}

function listCreatorPhotosWithProfiles() {
  return statements.listCreatorPhotosWithProfiles.all();
}

function findCreatorPhotoByFileName(fileName) {
  return statements.findCreatorPhotoByFileName.get(fileName) || null;
}

function insertCreatorPhoto(photo) {
  return statements.insertCreatorPhoto.run(photo);
}

function deleteCreatorPhoto(fileName) {
  return statements.deleteCreatorPhoto.run(fileName).changes;
}

function findChatUploadByFileName(fileName) {
  return statements.findChatUploadByFileName.get(fileName) || null;
}

function hasAiMatchMessage(userId, imageUrl) {
  return Boolean(statements.findAiMatchMessage.get(userId, imageUrl));
}

function insertChatUpload(upload) {
  return statements.insertChatUpload.run(upload);
}

function deleteChatUpload(fileName) {
  return statements.deleteChatUpload.run(fileName).changes;
}

function deleteMessage(messageId) {
  return statements.deleteMessage.run(messageId).changes;
}

function findSession(sessionId, now = Date.now()) {
  const sessionUserId = statements.findSessionUserId.get(sessionId)?.user_id;
  if (!sessionUserId || isAccountSuspended(sessionUserId, now)) return null;
  const row = statements.findSession.get(sessionId, now);
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    expires_at: row.expires_at,
    user: {
      id: row.user_id_value,
      username: row.username,
      email: row.email || null,
      needsEmail: !row.email,
      email_verified: row.email_verified,
      emailVerified: row.email_verified === 1,
      age_confirmed_at: row.age_confirmed_at,
      privacy_policy_accepted_at: row.privacy_policy_accepted_at,
      privacy_policy_version: row.privacy_policy_version,
      terms_accepted_at: row.terms_accepted_at,
      terms_version: row.terms_version,
      verified_at: row.verified_at,
      role: row.role,
      activeIdentityId: row.active_identity_id,
      activeIdentityType: row.active_identity_type,
      creatorProfile: row.active_identity_type === 'creator'
        ? {
            id: row.active_identity_id,
            businessName: row.creator_business_name,
            category: row.creator_category,
            profilePhoto: row.creator_profile_photo,
            bio: row.creator_bio,
            hourlyRateMinor: row.creator_hourly_rate_minor,
            gear: row.creator_gear,
            acceptBookings: row.creator_accept_bookings === 1,
            messagePolicy: row.creator_message_policy || 'everyone',
          }
        : null,
      spot: row.spot,
      phone: row.phone,
      bio: row.bio,
      verified: row.verified === 1,
      allowGemini: row.allow_gemini === 1,
      hidePeopleYouMayKnow: row.hide_pymk === 1,
      suggestMe: row.suggest_me === 1,
      pymkPromptAnswered: row.pymk_prompt_answered === 1,
      faceMatchOptIn: row.face_match_opt_in === 1,
      hourly_rate: row.hourly_rate,
      accept_bookings: row.accept_bookings,
      creatorMessagePolicy: row.creator_message_policy || 'everyone',
      has_profile_photo: row.has_profile_photo,
      created_at: row.created_at,
    },
  };
}

function insertUser(user) {
  return db.transaction(() => {
    const userId = statements.insertUser.run(user).lastInsertRowid;
    statements.insertIdentity.run(userId, 'personal');
    return userId;
  })();
}

function findPersonalIdentityByAccountId(userId) {
  return statements.findPersonalIdentityByAccountId.get(userId) || null;
}

function findIdentityById(identityId) {
  return statements.findIdentityById.get(identityId) || null;
}

function updateProfileWithDailyNameLimit({
  user_id,
  identity_type,
  display_name,
  business_name_key,
  bio,
  now = Date.now(),
}) {
  if (!['personal', 'creator'].includes(identity_type)) {
    throw new TypeError('A valid profile identity type is required.');
  }
  const utc_date = new Date(now).toISOString().slice(0, 10);
  return db.transaction(() => {
    const currentProfile = identity_type === 'creator'
      ? statements.findCreatorDisplayName.get(user_id)
      : statements.findPersonalDisplayName.get(user_id);
    if (!currentProfile) return { changes: 0, dailyLimitReached: false };

    const currentName = identity_type === 'creator'
      ? currentProfile.business_name
      : currentProfile.spot;
    if (currentName !== display_name) {
      const countResult = statements.incrementProfileNameChangeDay.run({
        user_id,
        utc_date,
      });
      if (countResult.changes !== 1) {
        return { changes: 0, dailyLimitReached: true };
      }
    }

    const changes = identity_type === 'creator'
      ? statements.updateCreatorProfileBasics.run({
          user_id,
          business_name: display_name,
          business_name_key,
          bio,
        }).changes
      : statements.updatePersonalProfile.run({
          id: user_id,
          spot: display_name,
          bio,
        }).changes;
    return { changes, dailyLimitReached: false };
  })();
}

function findCreatorProfileByUserId(userId) {
  return statements.findCreatorProfileByUserId.get(userId) || null;
}

function findCreatorProfileByIdentityId(identityId) {
  return statements.findCreatorProfileByIdentityId.get(identityId) || null;
}

function isCreatorBusinessNameAvailable(businessNameKey, userId) {
  return !statements.isCreatorBusinessNameAvailable.get({
    business_name_key: businessNameKey,
    user_id: userId,
  });
}

function saveCreatorProfile(profile) {
  const profileWithDefaults = {
    ...profile,
    gear: profile.gear || '[]',
  };
  return db.transaction(() => {
    let existing = statements.findCreatorProfileByUserId.get(profileWithDefaults.user_id);
    if (!existing) {
      const identityId = statements.insertIdentity.run(
        profileWithDefaults.user_id,
        'creator',
      ).lastInsertRowid;
      statements.insertCreatorProfile.run({
        ...profileWithDefaults,
        identity_id: identityId,
      });
      existing = { identity_id: identityId };
    } else {
      if (existing.business_name !== profileWithDefaults.business_name) {
        const countResult = statements.incrementProfileNameChangeDay.run({
          user_id: profileWithDefaults.user_id,
          utc_date: new Date().toISOString().slice(0, 10),
        });
        if (countResult.changes !== 1) {
          const error = new Error('Daily display-name change limit reached.');
          error.code = 'PROFILE_NAME_DAILY_LIMIT';
          throw error;
        }
      }
      statements.updateCreatorProfile.run(profileWithDefaults);
    }
    statements.updateCreatorRole.run(profileWithDefaults.user_id);
    return statements.findCreatorProfileByUserId.get(profileWithDefaults.user_id);
  })();
}

function updateCreatorBookingAcceptance(userId, acceptBookings) {
  return statements.updateCreatorBookingAcceptance.run(
    acceptBookings ? 1 : 0,
    userId,
  ).changes;
}

function setSessionIdentity(sessionId, userId, identityId) {
  return db.transaction(() => {
    const identity = statements.findIdentityForAccount.get(identityId, userId);
    if (!identity) return 0;
    if (identity.identity_type === 'creator' &&
        !statements.findCreatorProfileByIdentityId.get(identityId)) return 0;
    const currentIdentity = statements.findSessionIdentityType.get(sessionId, userId);
    const changes = statements.setSessionIdentity.run(identityId, sessionId, userId).changes;
    if (changes === 1 && currentIdentity?.identity_type === 'creator' &&
        identity.identity_type === 'personal' &&
        currentIdentity.identity_id !== identityId) {
      statements.requireCreatorAvailabilityToggle.run(userId);
      statements.setCreatorAvailability.run(0, null, userId);
    }
    return changes;
  })();
}

function setCreatorAvailability(userId, available, availableUntil = null) {
  if (!Number.isSafeInteger(userId) || typeof available !== 'boolean') {
    throw new TypeError('Creator availability requires a user id and boolean state.');
  }
  if (available &&
      (!Number.isSafeInteger(availableUntil) || availableUntil <= Date.now())) {
    throw new RangeError('Creator availability requires a future expiry.');
  }
  if (!available && availableUntil !== null) {
    throw new TypeError('Unavailable Creators cannot have an expiry.');
  }
  return statements.setCreatorAvailability.run(
    available ? 1 : 0,
    availableUntil,
    userId,
  ).changes;
}

function expireCreatorAvailability(now = Date.now()) {
  return db.transaction(() => {
    const expiredUserIds = statements.findExpiredCreatorAvailability.all(now)
      .map((row) => row.user_id);
    if (expiredUserIds.length) statements.expireCreatorAvailability.run(now);
    return expiredUserIds;
  })();
}

function setCreatorAvailabilityToggleRequired(userId, required) {
  return statements.setCreatorAvailabilityToggleRequired.run(
    userId,
    required ? 1 : 0,
  ).changes;
}

function creatorAvailabilityToggleRequired(userId) {
  return statements.creatorAvailabilityToggleRequired.get(userId)
    ?.require_availability_toggle === 1;
}

function findByLoginIdentifier(identifier) {
  return statements.findByLoginIdentifier.get({ identifier });
}

function confirmUserAge(userId, confirmedAt = Date.now()) {
  return statements.confirmUserAge.run({
    id: userId,
    confirmed_at: confirmedAt,
  }).changes;
}

function findByUsername(username) {
  return statements.findByUsername.get(username);
}

function findByEmail(email) {
  return statements.findByEmail.get(email);
}

function setUserEmail(id, email) {
  return statements.setUserEmail.run({ id, email }).changes;
}

function setPendingUserEmail(id, email, lastSentAt) {
  return db.transaction(() => {
    const changes = statements.setPendingUserEmail.run({ id, email }).changes;
    if (changes !== 1) return 0;
    statements.invalidateEmailVerificationCode.run({
      user_id: id,
      expires_at: lastSentAt + 10 * 60 * 1000,
      last_sent_at: lastSentAt,
    });
    return 1;
  })();
}

function findById(id) {
  statements.expireAccountSuspensionForUser.run(id, Date.now());
  return statements.findById.get(id);
}

function findPasswordHash(userId) {
  return statements.findPasswordHash.get(userId)?.password_hash || null;
}

function updatePasswordAndDeleteOtherSessions(userId, currentSessionId, passwordHash) {
  return db.transaction(() => {
    const updated = statements.updatePasswordAndDeleteOtherSessions.run({
      user_id: userId,
      password_hash: passwordHash,
    }).changes;
    if (updated !== 1) return false;
    statements.deleteOtherSessions.run(userId, currentSessionId);
    statements.deletePasswordResetToken.run(userId);
    return true;
  })();
}

function setFaceMatchOptIn(userId, enabled, now = Date.now(), consentVersion = null) {
  const value = enabled ? 1 : 0;
  return statements.setFaceMatchOptIn.run(
    value, value, now, value, consentVersion, value, value, userId,
  ).changes;
}

function isFaceMatchOptedIn(userId) {
  return statements.isFaceMatchOptedIn.get(userId)?.face_match_opt_in === 1;
}

function getFaceMatchState(userId) {
  const row = statements.getFaceMatchState.get(userId);
  if (!row) return null;
  return {
    optIn: row.face_match_opt_in === 1,
    consentAt: Number.isSafeInteger(row.face_match_consent_at)
      ? row.face_match_consent_at
      : null,
    consentVersion: typeof row.face_match_consent_version === 'string'
      ? row.face_match_consent_version
      : null,
    referenceUpdatedAt: Number.isSafeInteger(row.face_reference_updated_at)
      ? row.face_reference_updated_at
      : null,
    lastChangedAt: Number.isSafeInteger(row.face_reference_last_changed_at)
      ? row.face_reference_last_changed_at
      : null,
    hasReferenceImage: row.has_reference_image === 1,
  };
}

function deleteAiMatchMessagesForUser(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return 0;
  return statements.deleteAiMatchMessagesForUser.run(userId).changes;
}

const STALE_FACE_CONSENT_MS = 90 * 24 * 60 * 60 * 1000;

// Consent that is not for the current legal version and has not been
// re-agreed within the stale window loses its stored reference photo and
// AI-match results. The consent record itself (timestamp + version) and the
// last-change timestamp are kept. Sends no email.
function cleanupStaleFaceMatchConsent(now = Date.now(), legalVersion, staleAfterMs = STALE_FACE_CONSENT_MS) {
  if (typeof legalVersion !== 'string' || legalVersion.length === 0) return 0;
  const cutoff = now - staleAfterMs;
  return db.transaction(() => {
    const userIds = statements.findStaleFaceConsentUsers
      .all(legalVersion, cutoff)
      .map((row) => row.id);
    for (const userId of userIds) {
      statements.clearStaleFaceReference.run(userId);
      statements.deleteAiMatchMessagesForUser.run(userId);
    }
    return userIds.length;
  })();
}

function recordFaceReferenceChange(userId, changedAt = Date.now()) {
  return statements.recordFaceReferenceChange.run(changedAt, userId).changes;
}

function setCreatorMessagePolicy(userId, policy) {
  return statements.setCreatorMessagePolicy.run(policy, userId).changes;
}

function getNotificationPreferences(userId) {
  const row = statements.findNotificationPreferences.get(userId);
  return row
    ? {
        messages: row.messages === 1,
        bookings: row.bookings === 1,
        likes: row.likes === 1,
        comments: row.comments === 1,
      }
    : { messages: true, bookings: true, likes: false, comments: false };
}

function saveNotificationPreferences(userId, preferences) {
  return statements.saveNotificationPreferences.run({
    user_id: userId,
    messages: preferences.messages ? 1 : 0,
    bookings: preferences.bookings ? 1 : 0,
    likes: preferences.likes ? 1 : 0,
    comments: preferences.comments ? 1 : 0,
  }).changes;
}

function addUserBlock(blockerId, blockedId, createdAt = Date.now()) {
  const [userLowId, userHighId] = [blockerId, blockedId].sort((a, b) => a - b);
  return db.transaction(() => {
    const changes = statements.insertUserBlock.run(blockerId, blockedId, createdAt).changes;
    statements.deleteFriendshipPair.run(userLowId, userHighId);
    return changes;
  })();
}

function removeUserBlock(blockerId, blockedId) {
  return statements.deleteUserBlock.run(blockerId, blockedId).changes;
}

function sendFriendRequestByUsername(requesterId, username, now = Date.now()) {
  if (!Number.isSafeInteger(requesterId) || requesterId <= 0 ||
      typeof username !== 'string' || username.length === 0) {
    return 'ignored';
  }

  return db.transaction(() => {
    const target = statements.findFriendRequestTargetByUsername.get(username);
    if (!target || target.id === requesterId ||
        !statements.isEligibleFriendTarget.get(target.id, now) ||
        statements.areUsersBlocked.get(requesterId, target.id, target.id, requesterId)) {
      return 'ignored';
    }

    const [userLowId, userHighId] =
      [requesterId, target.id].sort((a, b) => a - b);
    statements.deleteExpiredDeclinedFriendRequests.run(
      now - 7 * 24 * 60 * 60 * 1000,
    );
    if (statements.hasRecentDeclinedFriendRequest.get(
      userLowId,
      userHighId,
      now - 7 * 24 * 60 * 60 * 1000,
    )) return 'ignored';

    const friendship = statements.findFriendshipPair.get(userLowId, userHighId);
    if (friendship?.status === 'accepted') return 'ignored';
    if (friendship?.status === 'pending') {
      if (friendship.requester_id !== target.id) return 'ignored';
      const changes = statements.acceptFriendshipByReceiver.run(
        now, userLowId, userHighId, requesterId,
      ).changes;
      return changes === 1 ? 'accepted' : 'ignored';
    }

    const outgoing = statements.countPendingFriendshipsByRequester.get(requesterId).count;
    if (outgoing >= 20) return 'ignored';

    statements.insertFriendship.run(
      userLowId, userHighId, requesterId, now, now,
    );
    return 'created';
  })();
}

function listFriendshipsForAccount(userId, now = Date.now()) {
  const rows = statements.listFriendshipsForAccount.all({ user_id: userId, now });
  const friends = [];
  const incomingRequests = [];
  const outgoingRequests = [];
  for (const row of rows) {
    const displayName = row.spot?.trim() || row.username;
    const avatarInitials = displayName
      .split(/\s+/u)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => Array.from(part)[0] || '')
      .join('')
      .toLocaleUpperCase();
    const friendship = {
      friendshipId: `${row.user_low_id}:${row.user_high_id}`,
      otherUserId: row.other_user_id,
      displayName,
      username: `@${row.username}`,
      avatarInitials,
      hasAvatarPhoto: row.has_avatar_photo === 1,
      createdAt: row.created_at,
      peerId: row.personal_identity_id || null,
    };
    if (row.status === 'accepted') {
      friends.push(friendship);
    } else if (row.requester_id === userId) {
      outgoingRequests.push(friendship);
    } else {
      incomingRequests.push(friendship);
    }
  }
  return { friends, incomingRequests, outgoingRequests };
}

function updateFriendshipForAccount(userId, otherUserId, action, now = Date.now()) {
  if (!Number.isSafeInteger(userId) || userId <= 0 ||
      !Number.isSafeInteger(otherUserId) || otherUserId <= 0 ||
      userId === otherUserId) return false;
  const [userLowId, userHighId] = [userId, otherUserId].sort((a, b) => a - b);
  return db.transaction(() => {
    if (!statements.findFriendshipPair.get(userLowId, userHighId)) return false;
    if (statements.areUsersBlocked.get(userId, otherUserId, otherUserId, userId)) {
      return false;
    }
    if (action === 'accept') {
      if (!statements.isEligibleFriendTarget.get(otherUserId, now)) return false;
      return statements.acceptFriendshipByReceiver.run(
        now, userLowId, userHighId, userId,
      ).changes === 1;
    }
    if (action === 'decline') {
      const declined = statements.declineFriendshipByReceiver.run(
        userLowId, userHighId, userId,
      ).changes === 1;
      if (!declined) return false;
      statements.recordDeclinedFriendRequest.run(userLowId, userHighId, now);
      return true;
    }
    if (action === 'cancel') {
      return statements.cancelFriendshipByRequester.run(
        userLowId, userHighId, userId,
      ).changes === 1;
    }
    if (action === 'remove') {
      return statements.removeAcceptedFriendship.run(userLowId, userHighId).changes === 1;
    }
    return false;
  })();
}

function listBlockedUsers(userId) {
  return statements.listBlockedUsers.all(userId).map((user) => ({
    id: user.id,
    displayName: user.spot || user.username,
  }));
}

function areUsersBlocked(firstId, secondId) {
  return Boolean(statements.areUsersBlocked.get(
    firstId,
    secondId,
    secondId,
    firstId,
  ));
}

const PYMK_DAILY_CARD_LIMIT = 10;
const PYMK_DAILY_RETENTION_DAYS = 30;

function utcDayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function mapPymkCard(row) {
  return {
    id: row.id,
    identityId: row.identityId ?? null,
    name: row.name || row.username || 'Student',
    username: row.username || '',
    photoUrl: row.photoUrl ?? null,
    mutualFriends: Number(row.mutualFriends) || 0,
  };
}

function listEligiblePymkCandidates(viewerUserId, now) {
  return statements.pymkEligibleCandidates.all({
    viewer: viewerUserId,
    now,
  });
}

function pruneOldPymkDailyState(now) {
  const cutoff = utcDayKey(now - PYMK_DAILY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  statements.prunePymkDailyCards.run(cutoff);
  statements.prunePymkDailyState.run(cutoff);
}

function listPeopleYouMayKnow(viewerUserId, now = Date.now()) {
  if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0) return [];
  const servedDate = utcDayKey(now);
  return db.transaction(() => {
    const state = statements.getPymkDailyState.get(viewerUserId, servedDate);
    if (!state) {
      pruneOldPymkDailyState(now);
      statements.insertPymkDailyState.run(viewerUserId, servedDate, now);
      const eligible = listEligiblePymkCandidates(viewerUserId, now);
      eligible.slice(0, PYMK_DAILY_CARD_LIMIT).forEach((row, index) => {
        statements.insertPymkDailyCard.run(
          viewerUserId,
          servedDate,
          row.id,
          index,
          now,
        );
      });
    }
    const eligibleById = new Map(
      listEligiblePymkCandidates(viewerUserId, now).map((row) => [row.id, row]),
    );
    return statements.listPymkDailyActiveIds
      .all(viewerUserId, servedDate)
      .map((row) => eligibleById.get(row.candidate_user_id))
      .filter(Boolean)
      .map(mapPymkCard);
  })();
}

function rerollPeopleYouMayKnow(viewerUserId, now = Date.now()) {
  if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0) {
    return { allowed: false, people: [] };
  }
  const servedDate = utcDayKey(now);
  return db.transaction(() => {
    const state = statements.getPymkDailyState.get(viewerUserId, servedDate);
    if (!state) {
      pruneOldPymkDailyState(now);
      statements.insertPymkDailyState.run(viewerUserId, servedDate, now);
    } else if (state.reroll_used === 1) {
      return { allowed: false, people: [] };
    }
    const marked = statements.markPymkDailyRerollUsed.run(
      now,
      viewerUserId,
      servedDate,
    ).changes === 1;
    if (!marked) return { allowed: false, people: [] };

    const servedIds = new Set(
      statements.listPymkDailyServedIds
        .all(viewerUserId, servedDate)
        .map((row) => row.candidate_user_id),
    );
    const fresh = listEligiblePymkCandidates(viewerUserId, now)
      .filter((row) => !servedIds.has(row.id))
      .slice(0, PYMK_DAILY_CARD_LIMIT);
    statements.deactivatePymkDailyCards.run(viewerUserId, servedDate);
    fresh.forEach((row, index) => {
      statements.insertPymkDailyCard.run(
        viewerUserId,
        servedDate,
        row.id,
        index,
        now,
      );
    });
    return { allowed: true, people: fresh.map(mapPymkCard) };
  })();
}

function hidePymkCandidateForViewer(viewerUserId, candidateUserId, now = Date.now()) {
  if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0 ||
      !Number.isSafeInteger(candidateUserId) || candidateUserId <= 0 ||
      viewerUserId === candidateUserId) {
    return 0;
  }
  return statements.insertPymkHiddenInterest.run(
    viewerUserId,
    candidateUserId,
    now,
  ).changes;
}

function updatePeopleYouMayKnowPrefs(userId, { hidePeopleYouMayKnow, suggestMe } = {}) {
  const current = findById(userId);
  if (!current) return 0;
  const hide = hidePeopleYouMayKnow === undefined
    ? current.hide_pymk === 1
    : Boolean(hidePeopleYouMayKnow);
  const suggest = suggestMe === undefined
    ? current.suggest_me === 1
    : Boolean(suggestMe);
  return statements.updatePeopleYouMayKnowPrefs.run(hide ? 1 : 0, suggest ? 1 : 0, userId).changes;
}

function saveCreator(userId, creatorIdentityId, now = Date.now()) {
  return statements.saveCreator.run(userId, creatorIdentityId, now).changes;
}

function unsaveCreator(userId, creatorIdentityId) {
  return statements.unsaveCreator.run(userId, creatorIdentityId).changes;
}

function isCreatorSaved(userId, creatorIdentityId) {
  return Boolean(statements.isCreatorSaved.get(userId, creatorIdentityId));
}

function listSavedCreatorIds(userId) {
  return statements.listSavedCreatorIds.all(userId).map((row) => row.creator_identity_id);
}

function listSavedCreators(userId) {
  return statements.listSavedCreators.all(userId);
}

function listFellowCreators(viewerUserId, now = Date.now()) {
  if (!Number.isSafeInteger(viewerUserId) || viewerUserId <= 0) return [];
  const friendIds = statements.acceptedFriendIds
    .all(viewerUserId, viewerUserId, viewerUserId)
    .map((row) => row.other_id);
  const savedByViewer = new Set(listSavedCreatorIds(viewerUserId));

  const mutualByCreator = new Map();
  if (friendIds.length > 0) {
    const placeholders = friendIds.map(() => '?').join(', ');
    const rows = db.prepare(`
      SELECT creator_identity_id, user_id FROM saved_creators
      WHERE user_id IN (${placeholders})
    `).all(...friendIds);
    for (const row of rows) {
      mutualByCreator.set(
        row.creator_identity_id,
        (mutualByCreator.get(row.creator_identity_id) || 0) + 1,
      );
    }
  }

  // Booking/pairing hubs only boost ranking; they never surface a
  // creator on their own and are never exposed to the viewer.
  const bookedByFriendCreators = new Set();
  if (friendIds.length > 0) {
    const placeholders = friendIds.map(() => '?').join(', ');
    const bookingRows = db.prepare(`
      SELECT DISTINCT cp.identity_id AS creator_identity_id
      FROM bookings b
      JOIN creator_profiles cp ON cp.user_id = b.photographer_id
      WHERE b.client_id IN (${placeholders})
    `).all(...friendIds);
    for (const row of bookingRows) bookedByFriendCreators.add(row.creator_identity_id);
    const pairingRows = db.prepare(`
      SELECT DISTINCT cp.identity_id AS creator_identity_id
      FROM pairing_tokens pt
      JOIN creator_profiles cp ON cp.user_id = pt.creator_user_id
      WHERE pt.student_user_id IN (${placeholders})
        AND pt.claimed_at IS NOT NULL AND pt.revoked_at IS NULL
    `).all(...friendIds);
    for (const row of pairingRows) bookedByFriendCreators.add(row.creator_identity_id);
  }

  const saversCountByCreator = new Map(
    statements.savedCreatorCounts.all().map((row) => [row.creator_identity_id, row.count]),
  );
  const candidateIds = new Set([
    ...mutualByCreator.keys(),
    ...bookedByFriendCreators,
    ...saversCountByCreator.keys(),
  ]);

  const results = [];
  for (const creatorIdentityId of candidateIds) {
    if (savedByViewer.has(creatorIdentityId)) continue;
    const profile = findCreatorProfileByIdentityId(creatorIdentityId);
    if (!profile) continue;
    const creatorUserId = profile.user_id;
    if (creatorUserId === viewerUserId) continue;
    if (areUsersBlocked(viewerUserId, creatorUserId)) continue;
    const creatorAccount = findById(creatorUserId);
    if (!creatorAccount || creatorAccount.role === 'admin' ||
        isAccountSuspended(creatorUserId, now)) {
      continue;
    }
    const mutualSavers = mutualByCreator.get(creatorIdentityId) || 0;
    const saversCount = saversCountByCreator.get(creatorIdentityId) || 0;
    const bookedByFriends = bookedByFriendCreators.has(creatorIdentityId);
    if (mutualSavers < 1 && saversCount < 3) continue;
    results.push({
      creatorIdentityId,
      creatorUserId,
      businessName: profile.business_name,
      category: profile.category || '',
      hasProfilePhoto: Boolean(profile.profile_photo),
      mutualSavers,
      bookedByFriends,
      saversCount,
      score: mutualSavers * 3 + (bookedByFriends ? 2 : 0) + saversCount,
    });
  }
  return results
    .sort((left, right) => right.score - left.score || left.creatorIdentityId - right.creatorIdentityId)
    .slice(0, 10);
}

function hasAcceptedFriendship(firstId, secondId) {
  if (!Number.isSafeInteger(firstId) || firstId <= 0 ||
      !Number.isSafeInteger(secondId) || secondId <= 0 ||
      firstId === secondId) return false;
  const [userLowId, userHighId] = [firstId, secondId].sort((a, b) => a - b);
  return Boolean(statements.hasAcceptedFriendship.get(userLowId, userHighId));
}

function setPersonalSharing(identityId, userId, mode, expiresAt = null) {
  if (!['ghost', 'friends'].includes(mode)) {
    throw new TypeError('Personal map sharing mode must be ghost or friends.');
  }
  if (mode === 'ghost') expiresAt = null;
  if (mode === 'friends' &&
      (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())) {
    throw new TypeError('Friends sharing requires an expiry in the future.');
  }
  return statements.setPersonalSharing.run(
    mode,
    expiresAt,
    identityId,
    userId,
  ).changes;
}

function expirePersonalSharingModes(now = Date.now()) {
  return db.transaction(() => {
    const userIds = statements.findExpiredPersonalSharing.all(now)
      .map((row) => row.account_id);
    if (userIds.length > 0) statements.expirePersonalSharing.run(now);
    return userIds;
  })();
}

function hidePersonalSharingForAccount(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return 0;
  return statements.hidePersonalSharingForAccount.run(userId).changes;
}

function hasAcceptedBookingBetween(firstId, secondId) {
  return Boolean(statements.hasAcceptedBookingBetween.get({
    first_id: firstId,
    second_id: secondId,
  }));
}

function hasFutureAcceptedBooking(userId) {
  return Boolean(statements.hasFutureAcceptedBooking.get({ user_id: userId }));
}

function listOwnedFilesForAccount(userId) {
  return statements.listOwnedFilesForAccount.all(
    userId,
    userId,
    userId,
    userId,
    userId,
  );
}

function listRegisteredFileNames() {
  return statements.listRegisteredFileNames.all().map((row) => row.file_name);
}

function deleteAccount(userId) {
  return db.transaction(() => {
    const deleted = statements.deleteAccount.run(userId).changes === 1;
    if (!deleted) return false;
    const violations = db.pragma('foreign_key_check');
    if (violations.length > 0) {
      throw new Error('Account deletion left invalid foreign-key references.');
    }
    return true;
  })();
}

function upsertPasswordResetToken(token) {
  statements.upsertPasswordResetToken.run(token);
}

function deletePasswordResetTokenByHash(tokenHash) {
  return statements.deletePasswordResetTokenByHash.run(tokenHash).changes;
}

function findValidPasswordResetToken(tokenHash, now = Date.now()) {
  return statements.findValidPasswordResetToken.get(tokenHash, now);
}

function findEmailVerificationCode(userId) {
  return statements.findEmailVerificationCode.get(userId);
}

function upsertEmailVerificationCode(code) {
  statements.upsertEmailVerificationCode.run(code);
}

function consumeEmailVerificationAttempt(userId, now, maxAttempts) {
  return db.transaction(() => {
    const code = statements.findEmailVerificationCode.get(userId);
    if (!code) return { status: 'missing' };
    if (code.expires_at <= now) {
      statements.deleteEmailVerificationCode.run(userId);
      return { status: 'expired' };
    }
    if (code.attempts >= maxAttempts) return { status: 'exhausted' };

    const updated = statements.incrementEmailVerificationAttempt.run(
      userId,
      code.attempts,
      now,
    ).changes;
    if (updated !== 1) return { status: 'exhausted' };
    return {
      status: 'ready',
      code: { ...code, attempts: code.attempts + 1 },
    };
  })();
}

function markEmailVerified(userId, expectedCodeHash) {
  return db.transaction(() => {
    const currentCode = statements.findEmailVerificationCode.get(userId);
    if (!currentCode || currentCode.code_hash !== expectedCodeHash) return 0;
    const changes = statements.markEmailVerified.run(userId).changes;
    if (changes === 1) statements.deleteEmailVerificationCode.run(userId);
    return changes;
  })();
}

function deleteEmailVerificationCode(userId) {
  return statements.deleteEmailVerificationCode.run(userId).changes;
}

function upsertPendingRegistration(registration) {
  return statements.upsertPendingRegistration.run({
    ...registration,
    terms_accepted_at:
      registration.terms_accepted_at ?? registration.privacy_policy_accepted_at ?? 0,
    terms_version:
      registration.terms_version || registration.privacy_policy_version || '',
  });
}

function findPendingRegistrationByEmail(email) {
  return statements.findPendingRegistrationByEmail.get(email) || null;
}

function findPendingRegistrationByUsername(username) {
  return statements.findPendingRegistrationByUsername.get(username) || null;
}

function findPendingRegistrationByFlowTokenHash(tokenHash) {
  return statements.findPendingRegistrationByFlowTokenHash.get(tokenHash) || null;
}

function updatePendingRegistrationCode({
  flow_token_hash,
  code_hash,
  salt,
  code_expires_at,
  last_sent_at,
}) {
  return statements.updatePendingRegistrationCode.run(
    code_hash,
    salt,
    code_expires_at,
    last_sent_at,
    flow_token_hash,
  ).changes;
}

function touchPendingRegistrationSend(flowTokenHash, timestamp) {
  return statements.touchPendingRegistrationSend.run(timestamp, flowTokenHash).changes;
}

function updatePendingRegistrationEmail(flowTokenHash, email, existingEmail) {
  return statements.updatePendingRegistrationEmail.run(
    email,
    existingEmail ? 1 : 0,
    flowTokenHash,
  ).changes;
}

function consumePendingRegistrationAttempt(tokenHash, now, maxAttempts) {
  return db.transaction(() => {
    const registration = statements.findPendingRegistrationByFlowTokenHash.get(tokenHash);
    if (!registration) return { status: 'missing' };
    if (registration.expires_at <= now) {
      statements.deletePendingRegistrationByFlowTokenHash.run(tokenHash);
      return { status: 'expired' };
    }
    if (registration.existing_email !== 1 &&
        (!registration.code_hash || !registration.salt ||
         !registration.code_expires_at)) return { status: 'missing' };
    if (registration.existing_email !== 1 &&
        registration.code_expires_at <= now) return { status: 'expired' };
    if (registration.attempts >= maxAttempts) return { status: 'exhausted' };

    const updated = statements.incrementPendingRegistrationAttempt.run(
      tokenHash,
      registration.attempts,
      now,
    ).changes;
    if (updated !== 1) return { status: 'exhausted' };
    return {
      status: 'ready',
      registration: { ...registration, attempts: registration.attempts + 1 },
    };
  })();
}

function deleteExpiredPendingRegistrations(now = Date.now()) {
  return statements.deleteExpiredPendingRegistrations.run(now).changes;
}

function completePendingRegistration(tokenHash, expectedCodeHash, now = Date.now()) {
  return db.transaction(() => {
    const registration = statements.findPendingRegistrationByFlowTokenHash.get(tokenHash);
    if (!registration || registration.expires_at <= now ||
        registration.existing_email === 1 ||
        !Number.isSafeInteger(registration.age_confirmed_at) ||
        registration.age_confirmed_at <= 0 ||
        typeof registration.spot !== 'string' ||
        registration.spot.length < 2 ||
        !Number.isSafeInteger(registration.privacy_policy_accepted_at) ||
        registration.privacy_policy_accepted_at <= 0 ||
        typeof registration.privacy_policy_version !== 'string' ||
        !registration.privacy_policy_version ||
        !Number.isSafeInteger(registration.terms_accepted_at) ||
        registration.terms_accepted_at <= 0 ||
        typeof registration.terms_version !== 'string' ||
        !registration.terms_version ||
        registration.code_expires_at <= now ||
        registration.code_hash !== expectedCodeHash) return null;
    const userId = statements.insertVerifiedUser.run({
      username: registration.username,
      email: registration.email,
      password_hash: registration.password_hash,
      spot: registration.spot,
      phone: registration.phone,
      age_confirmed_at: registration.age_confirmed_at,
      privacy_policy_accepted_at: registration.privacy_policy_accepted_at,
      privacy_policy_version: registration.privacy_policy_version,
      terms_accepted_at: registration.terms_accepted_at,
      terms_version: registration.terms_version,
    }).lastInsertRowid;
    statements.insertIdentity.run(userId, 'personal');
    if (statements.deletePendingRegistrationByFlowTokenHash.run(tokenHash).changes !== 1) {
      throw new Error('Pending registration could not be completed atomically.');
    }
    return Number(userId);
  })();
}

function createGoogleAuthState(state) {
  statements.deleteExpiredGoogleAuthStates.run(state.created_at);
  return statements.insertGoogleAuthState.run({
    ...state,
    user_id: state.user_id || null,
  }).changes;
}

function consumeGoogleAuthState(stateHash, browserHash, now = Date.now()) {
  return db.transaction(() => {
    const state = statements.findGoogleAuthState.get(stateHash);
    if (!state || state.browser_hash !== browserHash) return null;
    statements.deleteGoogleAuthState.run(stateHash);
    return state.expires_at > now ? state : null;
  })();
}

function createGoogleOnboardingToken(token) {
  statements.deleteExpiredGoogleOnboardingTokens.run(token.created_at);
  return statements.insertGoogleOnboardingToken.run(token).changes;
}

function completeGoogleOnboarding(tokenHash, account, now = Date.now()) {
  return db.transaction(() => {
    const token = statements.findGoogleOnboardingToken.get(tokenHash);
    if (!token) return { status: 'missing' };
    if (token.expires_at <= now) {
      statements.deleteGoogleOnboardingToken.run(tokenHash);
      return { status: 'expired' };
    }
    if (statements.findByGoogleSubject.get(token.google_subject) ||
        statements.findAccountByEmail.get(token.email)) {
      return { status: 'account_exists' };
    }
    const userId = statements.insertGoogleUser.run({
      ...account,
      email: token.email,
      google_subject: token.google_subject,
      age_confirmed_at: now,
      privacy_policy_accepted_at: now,
      terms_accepted_at: now,
      terms_version: account.terms_version || account.privacy_policy_version || '',
    }).lastInsertRowid;
    statements.insertIdentity.run(userId, 'personal');
    if (statements.deleteGoogleOnboardingToken.run(tokenHash).changes !== 1) {
      throw new Error('Google onboarding token could not be consumed atomically.');
    }
    return { status: 'created', userId: Number(userId) };
  })();
}

function linkGoogleAccount(userId, googleSubject, verifiedEmail) {
  return db.transaction(() => {
    const account = statements.findGoogleLinkForUser.get(userId);
    if (!account) return { status: 'missing' };
    if (account.email?.toLowerCase() !== verifiedEmail.toLowerCase()) {
      return { status: 'email_mismatch' };
    }
    const linkedAccount = statements.findByGoogleSubject.get(googleSubject);
    if (linkedAccount && linkedAccount.id !== userId) {
      return { status: 'already_linked' };
    }
    const updated = statements.linkGoogleIdentity.run({
      user_id: userId,
      google_subject: googleSubject,
      email: verifiedEmail,
    }).changes;
    return updated === 1 || linkedAccount?.id === userId
      ? { status: 'linked' }
      : { status: 'conflict' };
  })();
}

function unlinkGoogleAccount(userId) {
  const methods = statements.findGoogleLinkForUser.get(userId);
  if (!methods?.google_subject) return { status: 'not_linked' };
  if (methods.password_auth_enabled !== 1) return { status: 'password_required' };
  return statements.unlinkGoogleIdentity.run(userId).changes === 1
    ? { status: 'unlinked' }
    : { status: 'conflict' };
}

function getAuthMethods(userId) {
  const methods = statements.findGoogleLinkForUser.get(userId);
  return {
    passwordLoginEnabled: methods?.password_auth_enabled === 1,
    googleLinked: typeof methods?.google_subject === 'string' &&
      methods.google_subject.length > 0,
  };
}

function grantAccountExport(userId, expiresAt) {
  return statements.upsertAccountExportGrant.run({
    user_id: userId,
    expires_at: expiresAt,
  }).changes;
}

function consumeAccountExportGrant(userId, now = Date.now()) {
  const grant = statements.findAccountExportGrant.get(userId);
  if (!grant) return false;
  statements.deleteAccountExportGrant.run(userId);
  return grant.expires_at > now;
}

// Returns only the account owner's own data with an explicit column
// allowlist: never password hashes, Google subjects, tokens, or sessions,
// and never other people's profile data (friends/blocks are usernames only).
function buildAccountExport(userId) {
  const user = statements.findOwnProfileForExport.get(userId);
  if (!user) return null;
  const creator = statements.findCreatorProfileByUserId.get(userId) || null;
  let gear = null;
  if (creator) {
    try {
      gear = JSON.parse(creator.gear || '[]');
    } catch {
      gear = creator.gear;
    }
  }
  return {
    exportedAt: new Date().toISOString(),
    profile: {
      id: user.id,
      username: user.username,
      email: user.email || null,
      emailVerified: user.email_verified === 1,
      displayName: user.spot || '',
      phone: user.phone || '',
      bio: user.bio || '',
      role: user.role || null,
      verified: user.verified === 1,
      profilePhoto: user.profile_photo || '',
      hourlyRate: user.hourly_rate ?? null,
      createdAt: user.created_at,
    },
    creatorProfile: creator ? {
      businessName: creator.business_name,
      category: creator.category,
      bio: creator.bio || '',
      gear,
      hourlyRate: creator.hourly_rate ?? null,
      acceptBookings: creator.accept_bookings === 1,
      messagePolicy: creator.message_policy || 'everyone',
      createdAt: creator.created_at,
    } : null,
    posts: statements.listOwnPostsForExport.all(userId).map((post) => ({
      id: post.id,
      caption: post.caption,
      preset: post.preset || '',
      photoFileName: post.photo_filename,
      createdAt: post.created_at,
      removedAt: post.removed_at || null,
    })),
    comments: statements.listOwnCommentsForExport.all(userId).map((comment) => ({
      id: comment.id,
      postId: comment.post_id,
      body: comment.body,
      createdAt: comment.created_at,
    })),
    likes: statements.listOwnLikesForExport.all(userId).map((like) => ({
      postId: like.post_id,
      createdAt: like.created_at,
    })),
    bookings: statements.listBookingsForExport.all(userId, userId, userId).map((booking) => ({
      id: booking.id,
      role: booking.role,
      eventDate: booking.event_date,
      eventTime: booking.event_time,
      details: booking.details,
      status: booking.status,
      completedAt: booking.completed_at || null,
      createdAt: booking.created_at,
    })),
    friends: {
      accepted: statements.listAcceptedFriendUsernamesForExport
        .all(userId, userId, userId)
        .map((row) => row.username),
      pending: statements.listPendingFriendUsernamesForExport
        .all(userId, userId, userId, userId)
        .map((row) => ({ username: row.username, direction: row.direction })),
    },
    blocks: statements.listBlockedUsernamesForExport
      .all(userId)
      .map((row) => row.username),
    notificationPreferences: getNotificationPreferences(userId),
    consent: {
      ageConfirmedAt: user.age_confirmed_at || null,
      privacyPolicyVersion: user.privacy_policy_version || '',
      privacyPolicyAcceptedAt: user.privacy_policy_accepted_at || null,
      faceMatchOptIn: user.face_match_opt_in === 1,
      faceMatchConsentAt: user.face_match_consent_at || null,
      faceMatchConsentVersion: user.face_match_consent_version || null,
      creatorPhotoMatchingEnabled: user.allow_gemini === 1,
      ...getAuthMethods(userId),
    },
    messagesSent: statements.listSentMessagesForExport.all(userId).map((message) => ({
      id: message.id,
      toUserId: message.to_user_id,
      text: message.text,
      imageUrl: message.image_url || null,
      aiMatch: message.ai_match === 1,
      createdAt: message.created_at,
    })),
  };
}

function getGoogleLinkDetails(userId) {
  const methods = statements.findGoogleLinkForUser.get(userId);
  if (!methods) return null;
  return {
    email: methods.email,
    passwordLoginEnabled: methods.password_auth_enabled === 1,
    passwordHash: methods.password_hash,
    googleSubject: methods.google_subject,
  };
}

function acceptPrivacyPolicy(userId, version, acceptedAt = Date.now()) {
  return statements.setPrivacyPolicyAcceptance.run(
    acceptedAt,
    version,
    userId,
  ).changes;
}

function acceptLegal(userId, version, acceptedAt = Date.now()) {
  return statements.setLegalAcceptance.run({
    user_id: userId,
    version,
    accepted_at: acceptedAt,
  }).changes;
}

function consumePasswordReset(tokenHash, passwordHash, now = Date.now()) {
  return db.transaction(() => {
    const token = statements.findValidPasswordResetToken.get(tokenHash, now);
    if (!token) return null;

    statements.setPasswordHash.run(passwordHash, token.user_id);
    statements.deletePasswordResetToken.run(token.user_id);
    statements.deleteSessionsForUser.run(token.user_id);
    return token.user_id;
  })();
}

function setUserRole(id, role) {
  return statements.setUserRole.run(role, id).changes;
}

function updateProfile(profile) {
  return statements.updateProfile.run(profile).changes;
}

function updatePersonalProfile(profile) {
  return statements.updatePersonalProfile.run(profile).changes;
}

function updateCreatorProfileBasics(profile) {
  return statements.updateCreatorProfileBasics.run(profile).changes;
}

function updateUserPhone(userId, phone) {
  return statements.updateUserPhone.run(phone, userId).changes;
}

function updateUserAllowGemini(userId, enabled) {
  return statements.updateUserAllowGemini.run(enabled ? 1 : 0, userId).changes;
}

function insertSession(session) {
  return statements.insertSession.run({
    ...session,
    active_identity_id: session.active_identity_id || null,
  });
}

function deleteSession(sessionId) {
  return statements.deleteSession.run(sessionId).changes;
}

function deleteSessionsForUser(userId) {
  return statements.deleteSessionsForUser.run(userId).changes;
}

function deleteOtherSessionsForUser(userId, currentSessionId) {
  return db.transaction(() => {
    const sessionIds = statements.listOtherSessionIds
      .all(userId, currentSessionId)
      .map((session) => session.id);
    statements.deleteOtherSessions.run(userId, currentSessionId);
    return sessionIds;
  })();
}

function deleteExpiredSessions(now = Date.now()) {
  return statements.deleteExpiredSessions.run(now).changes;
}

function setReferenceImage(userId, referenceImage, updatedAt = Date.now()) {
  if (userId && typeof userId === 'object') {
    const params = userId;
    const value = params.reference_image ?? params.referenceImage ?? '';
    return statements.setReferenceImage.run({
      id: params.id ?? params.user_id ?? params.userId,
      reference_image: value,
      updated_at: value ? (params.updated_at ?? updatedAt) : null,
    }).changes;
  }
  return statements.setReferenceImage.run({
    id: userId,
    reference_image: referenceImage,
    updated_at: referenceImage ? updatedAt : null,
  }).changes;
}

function getReferenceImage(userId) {
  const row = statements.getReferenceImage.get(userId);
  return row && typeof row.reference_image === 'string' ? row.reference_image : '';
}

function listClientsWithReferenceImage(limit = 26, legalVersion = null) {
  return statements.listClientsWithReferenceImage.all(legalVersion, limit);
}

function setProfilePhoto(userId, profilePhoto) {
  return statements.setProfilePhoto.run({ id: userId, profile_photo: profilePhoto }).changes;
}

function setCreatorProfilePhoto(userId, profilePhoto) {
  return statements.setCreatorProfilePhoto.run(profilePhoto, userId).changes;
}

function getProfilePhoto(userId) {
  const row = statements.getProfilePhoto.get(userId);
  return row && typeof row.profile_photo === 'string' ? row.profile_photo : '';
}

function insertPost(post) {
  return statements.insertPost.run({
    ...post,
    preset: typeof post.preset === 'string' ? post.preset : '',
    visibility: post.visibility === 'paired' ? 'paired' : 'public',
  }).lastInsertRowid;
}

function setPersonalMapVisibility(identityId, userId, visible) {
  return statements.setPersonalMapVisibility.run(
    visible ? 1 : 0,
    identityId,
    userId,
  ).changes;
}

function getPostInteractionSummary(postId, viewerId, identityId, now = Date.now()) {
  return statements.getPostInteractionSummary.get({
    post_id: postId,
    viewer_id: viewerId,
    identity_id: identityId,
    now,
  });
}

function setPostLike(postId, identityId, identityType, liked) {
  return liked
    ? statements.insertPostLike.run({
        post_id: postId,
        identity_id: identityId,
        identity_type: identityType,
      }).changes
    : statements.deletePostLike.run(postId, identityId).changes;
}

function listPostComments(postId, viewerId, now = Date.now()) {
  return statements.listPostComments.all({
    post_id: postId,
    viewer_id: viewerId,
    now,
  });
}

function insertPostComment(comment) {
  const { parent_comment_id, ...rest } = comment
  return Number(
    statements.insertPostComment.run({ ...rest, parent_comment_id: parent_comment_id ?? null })
      .lastInsertRowid,
  )
}

function findPostComment(id) {
  return statements.findPostComment.get(id) || null;
}

function deletePostCommentForAccount(id, accountId) {
  return statements.deletePostCommentForAccount.run(id, accountId).changes;
}

function deletePostComment(id) {
  return statements.deletePostComment.run(id).changes;
}

function deletePostCommentThread(id) {
  return db.transaction(() => {
    statements.deletePostCommentReplies.run(id);
    return statements.deletePostComment.run(id).changes;
  })();
}

function deletePost(id, actorId) {
  return db.prepare(`DELETE FROM posts WHERE id = ? AND owner_id = ?`).run(id, actorId).changes;
}

function setPostCommentLike(commentId, accountId, liked) {
  return liked
    ? statements.insertPostCommentLike.run(commentId, accountId, Date.now()).changes
    : statements.deletePostCommentLike.run(commentId, accountId).changes;
}

function countPostCommentLikes(commentId) {
  return statements.countPostCommentLikes.get(commentId)?.count || 0;
}

function pinPostComment(postId, commentId, pinned) {
  return db.transaction(() => {
    if (pinned) {
      statements.unpinPostComments.run(postId);
      return statements.pinPostComment.run(Date.now(), commentId).changes;
    }
    return statements.pinPostComment.run(null, commentId).changes;
  })();
}

function insertCampusEvent(event) {
  return Number(statements.insertCampusEvent.run(event).lastInsertRowid);
}

function findCampusEvent(id) {
  return statements.findCampusEvent.get(id);
}

function listCampusEvents(viewerId, now = Date.now(), limit = 50, identityType = null) {
  return statements.listCampusEvents.all({
    viewer_id: viewerId,
    now,
    limit,
    identity_type: identityType,
  });
}

function setCampusEventRsvp(eventId, accountId, going, now = Date.now()) {
  return going
    ? statements.insertEventRsvp.run({
        event_id: eventId,
        account_id: accountId,
        created_at: now,
      }).changes
    : statements.deleteEventRsvp.run(eventId, accountId).changes;
}

function createFeedPoll(poll, options) {
  return Number(db.transaction(() => {
    const pollId = statements.insertFeedPoll.run(poll).lastInsertRowid;
    options.forEach((label, position) => {
      statements.insertFeedPollOption.run({ poll_id: pollId, label, position });
    });
    return pollId;
  })());
}

function findFeedPoll(id) {
  return statements.findFeedPoll.get(id);
}

function findFeedPollOption(optionId, pollId) {
  return statements.findFeedPollOption.get(optionId, pollId);
}

function listFeedPolls(viewerId, now = Date.now(), limit = 50, identityType = null) {
  return statements.listFeedPolls.all({
    viewer_id: viewerId,
    now,
    limit,
    identity_type: identityType,
  })
    .map((poll) => ({
      ...poll,
      options: statements.listFeedPollOptions.all(poll.id),
    }));
}

function voteFeedPoll(pollId, optionId, accountId, now = Date.now()) {
  return statements.upsertFeedPollVote.run({
    poll_id: pollId,
    option_id: optionId,
    account_id: accountId,
    created_at: now,
  }).changes;
}

function findPostById(id) {
  return statements.findPostById.get(id);
}

function listPosts(limit = 50, now = Date.now(), viewerUserId = null, identityType = null) {
  return statements.listPosts.all(
    now,
    viewerUserId,
    viewerUserId,
    viewerUserId,
    identityType,
    identityType,
    viewerUserId,
    viewerUserId,
    limit,
  );
}

function createPairingToken({
  creatorUserId,
  studentUserId = null,
  bookingId = null,
  tokenHash,
  codeHash,
  createdAt,
  expiresAt,
}) {
  return db.transaction(() => {
    if (bookingId) {
      statements.revokePendingPairingForBooking.run(createdAt, bookingId);
    } else {
      statements.revokePendingManualPairings.run(createdAt, creatorUserId);
    }
    return statements.insertPairingToken.run({
      creator_user_id: creatorUserId,
      student_user_id: studentUserId,
      booking_id: bookingId,
      token_hash: tokenHash,
      code_hash: codeHash,
      created_at: createdAt,
      expires_at: expiresAt,
    }).lastInsertRowid;
  })();
}

function findPairingByBookingId(bookingId) {
  return statements.findPairingByBookingId.get(bookingId);
}

function revokePairingForCreator(pairingId, creatorUserId, now = Date.now()) {
  return statements.revokePairing.run(now, pairingId, creatorUserId).changes;
}

function findPairingByTokenHash(tokenHash) {
  return statements.findPairingByTokenHash.get(tokenHash);
}

function findPairingByCodeHash(codeHash) {
  return statements.findPairingByCodeHash.get(codeHash);
}

function findPairingById(id) {
  return statements.findPairingById.get(id);
}

function findActivePairingForCreator(creatorUserId) {
  return statements.findActivePairingForCreator.get(creatorUserId);
}

function claimPairing(id, studentUserId, now = Date.now()) {
  return statements.claimPairing.run(studentUserId, now, id, now).changes;
}

function hasClaimedPairing(creatorUserId, studentUserId) {
  return Boolean(statements.hasClaimedPairing.get(creatorUserId, studentUserId));
}

function listPairedPosts(creatorUserId, limit = 50, now = Date.now()) {
  return statements.listPairedPosts.all(creatorUserId, now, limit);
}

function listPostsForIdentity(identityId, limit = 50, now = Date.now()) {
  return statements.listPostsForIdentity.all(identityId, now, limit);
}

function countPostsForIdentity(identityId, now = Date.now()) {
  return statements.countPostsForIdentity.get(identityId, now).count;
}

function getProfilePostCounts(userId) {
  return Object.fromEntries(statements.getProfilePostCounts.all(userId)
    .map((row) => [row.identity_type, row.count]));
}

function insertBooking(booking) {
  return statements.insertBooking.run(booking).lastInsertRowid;
}

function findBookingById(id) {
  return statements.findBookingById.get(id);
}

function findPendingBookingByClientAndPhotographer(clientId, photographerId) {
  return statements.findPendingBookingByClientAndPhotographer.get(clientId, photographerId) || null;
}

function findAcceptedBookingByClientAndPhotographer(clientId, photographerId) {
  return statements.findAcceptedBookingByClientAndPhotographer.get(clientId, photographerId) || null;
}

function markBookingPaid(id, clientId, paidAt = Date.now()) {
  return statements.markBookingPaid.run({ id, client_id: clientId, paid_at: paidAt }).changes;
}

function listBookingsForPhotographer(photographerId) {
  return statements.listBookingsForPhotographer.all(photographerId);
}

function listBookingsForClient(clientId) {
  return statements.listBookingsForClient.all(clientId);
}

function updateBookingStatus(id, photographerId, status) {
  return statements.updateBookingStatus.run({ id, photographer_id: photographerId, status }).changes;
}

function completeBooking(id, photographerId, completedAt = Date.now()) {
  return statements.completeBooking.run({
    id,
    photographer_id: photographerId,
    completed_at: completedAt,
  }).changes;
}

function isAccountSuspended(userId, now = Date.now()) {
  statements.expireAccountSuspensionForUser.run(userId, now);
  return Boolean(statements.isAccountSuspended.get(userId, now));
}

function expireAccountSuspensions(now = Date.now()) {
  return statements.expireAccountSuspensions.run(now).changes;
}

function insertUserReport(report) {
  const result = statements.insertUserReport.run(report);
  return { id: Number(result.lastInsertRowid), changes: result.changes };
}

function findUserReport(id) {
  return statements.findUserReport.get(id) || null;
}

function findDuplicateUserReport(reporterId, targetType, targetId) {
  return statements.findDuplicateUserReport.get(reporterId, targetType, targetId) || null;
}

function listUserReports(status = null, reason = null) {
  return statements.listUserReports.all(status, status, reason, reason);
}

function updateUserReportAction(action) {
  return statements.updateUserReportAction.run(action).changes;
}

function recordUserReportAction({
  reportAction,
  audit,
  removePost = null,
  removeComment = null,
}) {
  return db.transaction(() => {
    if (removePost) {
      const removed = statements.softRemovePost.run(
        removePost.removed_at,
        removePost.removed_reason,
        removePost.id,
      ).changes;
      if (removed !== 1) return false;
    }
    if (removeComment && statements.deletePostComment.run(removeComment.id).changes !== 1) {
      return false;
    }
    if (statements.updateUserReportAction.run(reportAction).changes !== 1) {
      const error = new Error('Moderation report state changed during the action.');
      error.code = 'MODERATION_CONFLICT';
      throw error;
    }
    statements.insertModerationAudit.run(audit);
    return true;
  })();
}

function insertModerationAudit(entry) {
  return statements.insertModerationAudit.run(entry).lastInsertRowid;
}

function listModerationAudit() {
  return statements.listModerationAudit.all();
}

function insertAccountSuspension(suspension) {
  return statements.insertAccountSuspension.run(suspension).lastInsertRowid;
}

function createAccountSuspensionWithAudit(suspension, audit, reportAction = null) {
  return db.transaction(() => {
    const suspensionId = statements.insertAccountSuspension.run(suspension).lastInsertRowid;
    if (reportAction &&
        statements.updateUserReportAction.run(reportAction).changes !== 1) {
      const error = new Error('Moderation report state changed during the action.');
      error.code = 'MODERATION_CONFLICT';
      throw error;
    }
    statements.insertModerationAudit.run(audit);
    return suspensionId;
  })();
}

function findActiveAccountSuspension(userId, now = Date.now()) {
  return statements.findActiveAccountSuspension.get(userId, now) || null;
}

function updateAccountSuspensionStatus(suspension) {
  return statements.updateAccountSuspensionStatus.run(suspension).changes;
}

function updateAccountSuspensionWithAudit(suspension, audit) {
  return db.transaction(() => {
    if (statements.updateAccountSuspensionStatus.run(suspension).changes !== 1) {
      return false;
    }
    statements.insertModerationAudit.run(audit);
    return true;
  })();
}

function softRemovePost(id, reason, now = Date.now()) {
  return statements.softRemovePost.run(now, reason, id).changes;
}

function listExpiredReportSnapshots(now = Date.now()) {
  return statements.listExpiredReportSnapshots.all(now);
}

function purgeReportSnapshot(id, now = Date.now()) {
  return statements.purgeReportSnapshot.run(now, id).changes;
}

function listExpiredRemovedPostFiles(now = Date.now()) {
  const cutoff = now - 90 * 24 * 60 * 60 * 1000;
  return statements.listExpiredRemovedPostFiles.all(cutoff);
}

function markRemovedPostFilePurged(id, now = Date.now()) {
  return statements.markRemovedPostFilePurged.run(now, id).changes;
}

function deleteOldModerationAudit(now = Date.now()) {
  const cutoff = now - 365 * 24 * 60 * 60 * 1000;
  return statements.deleteOldModerationAudit.run(cutoff).changes;
}

function deleteExpiredPasswordResetTokens(now = Date.now()) {
  return statements.deleteExpiredPasswordResetTokens.run(now).changes;
}

function deleteExpiredEmailVerificationCodes(now = Date.now()) {
  return statements.deleteExpiredEmailVerificationCodes.run(now).changes;
}

function pruneDeclinedFriendRequests(now = Date.now()) {
  return statements.deleteExpiredDeclinedFriendRequests.run(
    now - 7 * 24 * 60 * 60 * 1000,
  ).changes;
}

function insertFaceMatchConsent(params) {
  return statements.insertFaceMatchConsent.run(params);
}

function getFaceMatchConsent(userId) {
  return statements.getFaceMatchConsent.get(userId) || null;
}

function listFaceMatchConsents(userId) {
  return statements.listFaceMatchConsents.all(userId);
}

function paymentsStatement(name) {
  const statement = statements[name];
  if (!statement) {
    throw new Error(`Payments are disabled: set PAYMENTS_ENABLED=true to use ${name}.`);
  }
  return statement;
}

function driveStatement(name) {
  const statement = statements[name];
  if (!statement) {
    throw new Error(`Creator Drive is disabled: set DRIVE_ENABLED=true to use ${name}.`);
  }
  return statement;
}

function featureFlagStatement(name) {
  const statement = statements[name];
  if (!statement) {
    throw new Error('Feature flags are disabled: set PAYMENTS_ENABLED=true or DRIVE_ENABLED=true.');
  }
  return statement;
}

function insertReceipt(params) {
  paymentsStatement('insertReceipt').run(params);
  return paymentsStatement('findReceiptByReferenceId').get(params.reference_id) || null;
}

function findReceiptByReferenceId(referenceId) {
  if (!statements.findReceiptByReferenceId) return null;
  return statements.findReceiptByReferenceId.get(referenceId) || null;
}

function updateReceiptStatus(params) {
  return paymentsStatement('updateReceiptStatus').run(params);
}

function listReceiptsForUser(userId) {
  return paymentsStatement('listReceiptsForUser').all(userId);
}

function insertCreatorLedger(params) {
  return paymentsStatement('insertCreatorLedger').run(params);
}

function listLedgerForCreator(creatorId) {
  return paymentsStatement('listLedgerForCreator').all(creatorId);
}

function settleLedgerEntry(id) {
  return paymentsStatement('settleLedgerEntry').run(id);
}

function insertUnlockEntitlement(params) {
  return paymentsStatement('insertUnlockEntitlement').run(params);
}

function getUnlockEntitlement(userId, itemType, itemId, creatorId) {
  if (!statements.getUnlockEntitlement) return null;
  return statements.getUnlockEntitlement.get(userId, itemType, itemId, creatorId) || null;
}

function insertDriveItem(params) {
  return driveStatement('insertDriveItem').run(params);
}

function listDriveItems(userId) {
  return driveStatement('listDriveItems').all(userId);
}

function getDriveItem(id) {
  if (!statements.getDriveItem) return null;
  return statements.getDriveItem.get(id) || null;
}

function publishDriveItem(params) {
  return driveStatement('publishDriveItem').run(params);
}

function setFaceMatchEligible(params) {
  return driveStatement('setFaceMatchEligible').run(params);
}

function getFeatureFlag(name) {
  if (!statements.getFeatureFlag) return null;
  return statements.getFeatureFlag.get(name) || null;
}

function setFeatureFlag(params, enabled, updatedBy) {
  const input = params && typeof params === 'object'
    ? params
    : { name: params, enabled, updated_by: updatedBy };
  const normalizedEnabled =
    input.enabled === true || input.enabled === 1 ||
    input.enabled === '1' || input.enabled === 'true' ? 1 : 0;
  return featureFlagStatement('setFeatureFlag').run({
    name: input.name,
    enabled: normalizedEnabled,
    updated_at: input.updated_at ?? Date.now(),
    updated_by: input.updated_by ?? null,
  });
}

function listFeatureFlags() {
  if (!statements.listFeatureFlags) return [];
  return statements.listFeatureFlags.all();
}

// --- Dispute helpers ---

function insertDispute(params) {
  return paymentsStatement('insertDispute').run(params);
}

function findDispute(id) {
  if (!statements.findDispute) return null;
  return statements.findDispute.get(id) || null;
}

function listDisputes(status = null, openedBy = null) {
  if (!statements.listDisputes) return [];
  if (status !== null && openedBy !== null) {
    return statements.listDisputesByStatusAndOpenedBy
      .all(status, openedBy);
  } else if (status !== null) {
    return statements.listDisputesByStatus.all(status);
  } else if (openedBy !== null) {
    return statements.listDisputesByOpenedBy.all(openedBy);
  }
  return statements.listDisputes.all();
}

function resolveDispute(id, resolutionNote, resolutionType) {
  if (!statements.findDispute || !statements.updateDisputeStatus) {
    throw new Error('Payments are disabled: set PAYMENTS_ENABLED=true to resolve disputes.');
  }
  const now = Date.now();
  return db.transaction(() => {
    const dispute = statements.findDispute.get(id);
    if (!dispute) return false;
    const updates = statements.updateDisputeStatus.run({
      id: dispute.id,
      status: 'resolved',
      resolution_note: resolutionNote,
      resolved_at: now,
    });
    if (updates.changes !== 1) return false;

    // Find the ledger entry for the disputed receipt.
    const ledgerEntry = statements.findLedgerByReceipt.get(dispute.receipt_id);
    if (ledgerEntry) {
      // resolutionType: 'creator_favor' → release frozen funds back to available
      // resolutionType: 'student_favor' → keep funds held for refund/review handling
      if (resolutionType === 'creator_favor') {
        statements.updateLedgerStatus.run({
          id: ledgerEntry.id,
          status: 'available',
        });
      } else if (resolutionType === 'student_favor') {
        statements.updateLedgerStatus.run({
          id: ledgerEntry.id,
          status: 'held_in_escrow',
        });
      }
    }
    return true;
  })();
}

function findLedgerByReceipt(receiptId) {
  if (!statements.findLedgerByReceipt) return null;
  return statements.findLedgerByReceipt.get(receiptId) || null;
}

// --- New statement definitions added below ---

function listDisputesByStatus(status) {
  if (!statements.listDisputesByStatus) return [];
  return statements.listDisputesByStatus.all(status);
}

function listDisputesByOpenedBy(userId) {
  if (!statements.listDisputesByOpenedBy) return [];
  return statements.listDisputesByOpenedBy.all(userId);
}

function listDisputesByStatusAndOpenedBy(status, userId) {
  if (!statements.listDisputesByStatusAndOpenedBy) return [];
  return statements.listDisputesByStatusAndOpenedBy
    .all(status, userId);
}

// --- End dispute helpers ---

function findDriveItemById(id) {
  if (!statements.getDriveItem) return null;
  return statements.getDriveItem.get(id) || null;
}

function getCreatorPhotoUnlockedBy(fileName) {
  if (!statements.getCreatorPhotoUnlockedBy) return null;
  return statements.getCreatorPhotoUnlockedBy.get(fileName) || null;
}

function setCreatorPhotoUnlockedBy(fileName, unlockedBy) {
  return paymentsStatement('setCreatorPhotoUnlockedBy').run(unlockedBy, fileName).changes;
}

try {
  cleanupOldMigrationBackups();
} catch (error) {
  console.warn(`[DB] Migration backup cleanup failed: ${error instanceof Error ? error.name : 'Unknown error'}`);
}


function ensureWaitlistSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS waitlist_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      role_intent TEXT NOT NULL DEFAULT 'student',
      campus_tag TEXT DEFAULT '',
      referral_code TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'waiting',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS invite_codes (
      code TEXT PRIMARY KEY,
      wave_label TEXT NOT NULL,
      max_uses INTEGER NOT NULL DEFAULT 200,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS invite_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL REFERENCES invite_codes(code),
      email TEXT NOT NULL COLLATE NOCASE,
      redeemed_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(code, email)
    );
    CREATE INDEX IF NOT EXISTS waitlist_entries_status_idx ON waitlist_entries(status, created_at);
    CREATE INDEX IF NOT EXISTS invite_codes_active_idx ON invite_codes(is_active, expires_at);
  `);
}
ensureWaitlistSchema();

function normalizeWaitlistEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function insertWaitlistEntry({ email, roleIntent = 'student', campusTag = '', referralCode = '' } = {}) {
  const normalizedEmail = normalizeWaitlistEmail(email);
  const role = roleIntent === 'creator' ? 'creator' : 'student';
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO waitlist_entries (email, role_intent, campus_tag, referral_code, status)
    VALUES (?, ?, ?, ?, 'waiting')
  `);
  const info = stmt.run(normalizedEmail, role, String(campusTag || '').trim().slice(0, 80), String(referralCode || '').trim().slice(0, 80));
  const row = db.prepare('SELECT * FROM waitlist_entries WHERE email = ?').get(normalizedEmail);
  return { created: info.changes > 0, entry: row || null };
}

function findWaitlistByEmail(email) {
  return db.prepare('SELECT * FROM waitlist_entries WHERE email = ?').get(normalizeWaitlistEmail(email)) || null;
}

function markWaitlistJoined(email) {
  return db.prepare("UPDATE waitlist_entries SET status = 'joined' WHERE email = ?").run(normalizeWaitlistEmail(email)).changes;
}

function findInviteCode(code) {
  const normalizedCode = String(code || '').trim().toUpperCase();
  if (!normalizedCode) return null;
  return db.prepare('SELECT code, wave_label, max_uses, used_count, expires_at, is_active, created_at FROM invite_codes WHERE code = ?').get(normalizedCode) || null;
}

const redeemInviteCode = db.transaction(({ code, email }) => {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const normalizedEmail = normalizeWaitlistEmail(email);
  const invite = db.prepare(`
    SELECT code, max_uses, used_count, expires_at, is_active
    FROM invite_codes
    WHERE code = ?
  `).get(normalizedCode);

  if (!invite || !invite.is_active) {
    return { ok: false, status: 403, error: 'Invalid or inactive invite code.' };
  }
  if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
    return { ok: false, status: 403, error: 'This wave invite code has expired.' };
  }
  if (invite.used_count >= invite.max_uses) {
    return { ok: false, status: 403, error: 'This wave is full. Join the waitlist for the next drop.' };
  }

  const updated = db.prepare(`
    UPDATE invite_codes
    SET used_count = used_count + 1
    WHERE code = ? AND is_active = 1 AND used_count < max_uses
  `).run(normalizedCode);

  if (updated.changes === 0) {
    return { ok: false, status: 403, error: 'This wave just filled up.' };
  }

  db.prepare(`
    INSERT OR IGNORE INTO invite_redemptions (code, email)
    VALUES (?, ?)
  `).run(normalizedCode, normalizedEmail);

  db.prepare(`
    UPDATE waitlist_entries SET status = 'joined' WHERE email = ?
  `).run(normalizedEmail);

  return { ok: true, code: normalizedCode };
});
module.exports = {
  db,
  databasePath,
  insertUser,
  findByLoginIdentifier,
  findAccountByEmail: (email) => statements.findAccountByEmail.get(email) || null,
  findByGoogleSubject: (subject) => statements.findByGoogleSubject.get(subject) || null,
  createGoogleAuthState,
  consumeGoogleAuthState,
  createGoogleOnboardingToken,
  completeGoogleOnboarding,
  linkGoogleAccount,
  unlinkGoogleAccount,
  getAuthMethods,
  getGoogleLinkDetails,
  acceptPrivacyPolicy,
  acceptLegal,
  confirmUserAge,
  findByUsername,
  findByEmail,
  setUserEmail,
  setPendingUserEmail,
  findById,
  findPasswordHash,
  updatePasswordAndDeleteOtherSessions,
  setFaceMatchOptIn,
  isFaceMatchOptedIn,
  getFaceMatchState,
  recordFaceReferenceChange,
  deleteAiMatchMessagesForUser,
  cleanupStaleFaceMatchConsent,
  setCreatorMessagePolicy,
  getNotificationPreferences,
  saveNotificationPreferences,
  addUserBlock,
  removeUserBlock,
  setPersonalSharing,
  expirePersonalSharingModes,
  hidePersonalSharingForAccount,
  sendFriendRequestByUsername,
  listFriendshipsForAccount,
  updateFriendshipForAccount,
  listBlockedUsers,
  areUsersBlocked,
  hasAcceptedFriendship,
  insertFaceMatchConsent,
  getFaceMatchConsent,
  listFaceMatchConsents,
  insertReceipt,
  findReceiptByReferenceId,
  updateReceiptStatus,
  listReceiptsForUser,
  insertCreatorLedger,
  listLedgerForCreator,
  settleLedgerEntry,
  insertUnlockEntitlement,
  getUnlockEntitlement,
  getFeatureFlag,
  setFeatureFlag,
  listFeatureFlags,
  insertDispute,
  findDispute,
  listDisputes,
  resolveDispute,
  findLedgerByReceipt,
  listPeopleYouMayKnow,
  rerollPeopleYouMayKnow,
  hidePymkCandidateForViewer,
  updatePeopleYouMayKnowPrefs,
  saveCreator,
  unsaveCreator,
  isCreatorSaved,
  listSavedCreatorIds,
  listSavedCreators,
  listFellowCreators,
  hasAcceptedBookingBetween,
  hasFutureAcceptedBooking,
  listOwnedFilesForAccount,
  listRegisteredFileNames,
  deleteAccount,
  upsertPasswordResetToken,
  deletePasswordResetTokenByHash,
  findValidPasswordResetToken,
  findEmailVerificationCode,
  upsertEmailVerificationCode,
  consumeEmailVerificationAttempt,
  markEmailVerified,
  deleteEmailVerificationCode,
  upsertPendingRegistration,
  findPendingRegistrationByEmail,
  findPendingRegistrationByUsername,
  findPendingRegistrationByFlowTokenHash,
  updatePendingRegistrationCode,
  touchPendingRegistrationSend,
  updatePendingRegistrationEmail,
  consumePendingRegistrationAttempt,
  deleteExpiredPendingRegistrations,
  completePendingRegistration,
  consumePasswordReset,
  setUserRole,
  updateProfile,
  updatePersonalProfile,
  updateProfileWithDailyNameLimit,
  updateCreatorProfileBasics,
  updateUserPhone,
  updateUserAllowGemini,
  insertSession,
  findSession,
  deleteSessionsForUser,
  deleteOtherSessionsForUser,
  findPersonalIdentityByAccountId,
  findIdentityById,
  findCreatorProfileByUserId,
  findCreatorProfileByIdentityId,
  isCreatorBusinessNameAvailable,
  saveCreatorProfile,
  updateCreatorBookingAcceptance,
  setCreatorAvailability,
  expireCreatorAvailability,
  setSessionIdentity,
  setCreatorAvailabilityToggleRequired,
  creatorAvailabilityToggleRequired,
  deleteSession,
  deleteExpiredSessions,
  setReferenceImage,
  getReferenceImage,
  listClientsWithReferenceImage,
  setProfilePhoto,
  setCreatorProfilePhoto,
  getProfilePhoto,
  insertPost,
  createPairingToken,
  findPairingByBookingId,
  revokePairingForCreator,
  findPairingByTokenHash,
  findPairingByCodeHash,
  findPairingById,
  findActivePairingForCreator,
  claimPairing,
  hasClaimedPairing,
  listPairedPosts,
  setPersonalMapVisibility,
  getPostInteractionSummary,
  setPostLike,
  listPostComments,
  insertPostComment,
  findPostComment,
  deletePostCommentForAccount,
  deletePostComment,
  deletePostCommentThread,
  setPostCommentLike,
  countPostCommentLikes,
  pinPostComment,
  insertCampusEvent,
  findCampusEvent,
  listCampusEvents,
  setCampusEventRsvp,
  createFeedPoll,
  findFeedPoll,
  findFeedPollOption,
  listFeedPolls,
  voteFeedPoll,
  insertMessage,
  findMessageById,
  updateMessageText,
  toggleMessageReaction,
  hideMessageForIdentity,
  isMessageHiddenForIdentity,
  listMessagesForUser,
  listMessagesBetween,
  listAiMatchMessages,
  listMessagesAround,
  hasMessageWithImageForUser,
  listMessagesWithImageForUser,
  deleteMessage,
  insertCreatorPhoto,
  findCreatorPhotoByFileName,
  listCreatorPhotosForOwner,
  listCreatorPhotosWithProfiles,
  deleteCreatorPhoto,
  getCreatorPhotoUnlockedBy,
  setCreatorPhotoUnlockedBy,
  // Creator Drive functions
  insertDriveItem,
  listDriveItems,
  getDriveItem,
  findDriveItemById,
  publishDriveItem,
  setFaceMatchEligible,
  // End Creator Drive functions
  insertChatUpload,
  findChatUploadByFileName,
  deleteChatUpload,
  hasAiMatchMessage,
  findPostById,
  listPosts,
  listPostsForIdentity,
  countPostsForIdentity,
  getProfilePostCounts,
  insertBooking,
  markBookingPaid,
  findPendingBookingByClientAndPhotographer,
  findAcceptedBookingByClientAndPhotographer,
  findBookingById,
  listBookingsForPhotographer,
  listBookingsForClient,
  updateBookingStatus,
  completeBooking,
  isAccountSuspended,
  expireAccountSuspensions,
  insertUserReport,
  findUserReport,
  findDuplicateUserReport,
  listUserReports,
  updateUserReportAction,
  recordUserReportAction,
  insertModerationAudit,
  listModerationAudit,
  insertAccountSuspension,
  createAccountSuspensionWithAudit,
  findActiveAccountSuspension,
  updateAccountSuspensionStatus,
  updateAccountSuspensionWithAudit,
  softRemovePost,
  listExpiredReportSnapshots,
  listRetainedModerationFiles: (now = Date.now()) =>
    statements.listRetainedModerationFiles.all(now),
  listExpiredModerationFiles: (now = Date.now()) =>
    statements.listExpiredModerationFiles.all(now),
  clearRemovedModerationFile: (id) => statements.clearRemovedModerationFile.run(id).changes,
  purgeReportSnapshot,
  listExpiredRemovedPostFiles,
  markRemovedPostFilePurged,
  deleteOldModerationAudit,
  deleteExpiredPasswordResetTokens,
  deleteExpiredEmailVerificationCodes,
  pruneDeclinedFriendRequests,
  cleanupOldMigrationBackups,
  grantAccountExport,
  consumeAccountExportGrant,
  buildAccountExport,
  insertWaitlistEntry,
  findWaitlistByEmail,
  markWaitlistJoined,
  findInviteCode,
  redeemInviteCode,
};
