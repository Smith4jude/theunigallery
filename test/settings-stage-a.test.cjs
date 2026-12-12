'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

const root = path.join(__dirname, '..');
const databaseModule = path.join(root, 'db.js');

function runDatabaseScript(databasePath, source) {
  return spawnSync(process.execPath, ['-e', source], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
}

function initializeDatabase(databasePath) {
  return runDatabaseScript(
    databasePath,
    `require(${JSON.stringify(databaseModule)}).db.close();`,
  );
}

function cleanupDatabaseFiles(databasePath) {
  cleanupDatabaseArtifacts(databasePath);
}

test('Settings Stage A migration backs up, defaults safely, and is idempotent', () => {
  const databasePath = path.join(
    __dirname,
    `settings-stage-a-migration-${process.pid}-${Date.now()}.db`,
  );

  try {
    const initialized = initializeDatabase(databasePath);
    assert.equal(initialized.status, 0, `${initialized.stderr}\n${initialized.stdout}`);

    const database = new Database(databasePath);
    try {
      const userId = database.prepare(`
        INSERT INTO users (username, email, password_hash, role, spot)
        VALUES ('settings-migration-user', 'settings-migration@example.test', 'hash', 'photographer', 'Creator')
      `).run().lastInsertRowid;
      const identityId = database.prepare(`
        INSERT INTO profile_identities (account_id, identity_type)
        VALUES (?, 'creator')
      `).run(userId).lastInsertRowid;
      database.prepare(`
        INSERT INTO creator_profiles (
          identity_id, user_id, business_name, business_name_key,
          profile_photo, category, hourly_rate, accept_bookings, gear
        )
        VALUES (?, ?, 'Settings Studio', 'settings studio', '', 'Portrait', NULL, 0, '[]')
      `).run(identityId, userId);
      database.exec(`
        DROP TABLE notification_preferences;
        DROP TABLE user_blocks;
        DELETE FROM schema_migrations WHERE name = 'settings_stage_a_v1';
      `);
    } finally {
      database.close();
    }

    const migration = initializeDatabase(databasePath);
    assert.equal(migration.status, 0, `${migration.stderr}\n${migration.stdout}`);
    const backupPath = migration.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.ok(backupPath, migration.stdout);

    const backup = new Database(backupPath);
    try {
      assert.equal(backup.prepare(`
        SELECT COUNT(*) AS count FROM sqlite_master
        WHERE type = 'table' AND name IN ('user_blocks', 'notification_preferences')
      `).get().count, 0);
      assert.equal(backup.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations
        WHERE name = 'settings_stage_a_v1'
      `).get().count, 0);
    } finally {
      backup.close();
    }

    const migrated = new Database(databasePath);
    try {
      assert.equal(migrated.prepare(`
        SELECT face_match_opt_in FROM users WHERE username = 'settings-migration-user'
      `).get().face_match_opt_in, 0);
      assert.equal(migrated.prepare(`
        SELECT message_policy FROM creator_profiles WHERE business_name = 'Settings Studio'
      `).get().message_policy, 'everyone');
      assert.equal(migrated.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations
        WHERE name = 'settings_stage_a_v1'
      `).get().count, 1);
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }

    const repeated = initializeDatabase(databasePath);
    assert.equal(repeated.status, 0, `${repeated.stderr}\n${repeated.stdout}`);
    assert.doesNotMatch(repeated.stdout, /pre-migration backup/);
  } finally {
    cleanupDatabaseFiles(databasePath);
  }
});

test('snapshot retention migration resets legacy report deadlines idempotently', () => {
  const databasePath = path.join(
    __dirname,
    `settings-retention-migration-${process.pid}-${Date.now()}.db`,
  );
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();

  try {
    const initialized = initializeDatabase(databasePath);
    assert.equal(initialized.status, 0, `${initialized.stderr}\n${initialized.stdout}`);
    const database = new Database(databasePath);
    try {
      const insert = database.prepare(`
        INSERT INTO user_reports (
          reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, status, snapshot_json,
          created_at, handled_at, resolved_at, snapshot_expires_at
        ) VALUES (1, 'Reporter', 'profile', ?, 2, 'Target', 'harassment',
          ?, '{}', ?, ?, ?, ?)
      `);
      insert.run(
        'legacy-open',
        'open',
        now - 400 * day,
        null,
        null,
        now + day,
      );
      insert.run(
        'legacy-escalated',
        'escalated',
        now - 300 * day,
        now - 290 * day,
        null,
        null,
      );
      insert.run(
        'legacy-dismissed',
        'dismissed',
        now - 20 * day,
        now - 5 * day,
        now - 5 * day,
        now + 85 * day,
      );
      insert.run(
        'legacy-actioned',
        'actioned',
        now - 20 * day,
        now - 2 * day,
        now - 2 * day,
        now + 28 * day,
      );
      database.prepare(`
        DELETE FROM schema_migrations
        WHERE name = 'moderation_snapshot_retention_v2'
      `).run();
    } finally {
      database.close();
    }

    const migration = initializeDatabase(databasePath);
    assert.equal(migration.status, 0, `${migration.stderr}\n${migration.stdout}`);
    const migrationOutput = `${migration.stdout}\n${migration.stderr}`;
    const backupPath = migrationOutput.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.ok(backupPath, migrationOutput);
    assert.equal(fs.existsSync(backupPath), true);
    const migrated = new Database(databasePath);
    try {
      const expiries = Object.fromEntries(migrated.prepare(`
        SELECT target_id, snapshot_expires_at FROM user_reports
      `).all().map((row) => [row.target_id, row.snapshot_expires_at]));
      assert.equal(expiries['legacy-open'], now - 400 * day + 365 * day);
      assert.equal(expiries['legacy-escalated'], now - 300 * day + 365 * day);
      assert.equal(expiries['legacy-dismissed'], now - 5 * day + 30 * day);
      assert.equal(expiries['legacy-actioned'], now - 2 * day + 90 * day);
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }

    const repeated = initializeDatabase(databasePath);
    assert.equal(repeated.status, 0, `${repeated.stderr}\n${repeated.stdout}`);
    assert.doesNotMatch(repeated.stdout, /moderation snapshot retention migration/);
  } finally {
    cleanupDatabaseFiles(databasePath);
  }
});

test('Settings migration repairs message_policy when its migration marker already exists', () => {
  const databasePath = path.join(
    __dirname,
    `settings-stage-a-repair-${process.pid}-${Date.now()}.db`,
  );

  try {
    const initialized = initializeDatabase(databasePath);
    assert.equal(initialized.status, 0, `${initialized.stderr}\n${initialized.stdout}`);

    const database = new Database(databasePath);
    try {
      database.exec(`
        CREATE TABLE creator_profiles_legacy AS
        SELECT identity_id, identity_type, user_id, business_name, business_name_key,
               profile_photo, category, bio, hourly_rate, accept_bookings,
               gear, created_at
        FROM creator_profiles;
        DROP TABLE creator_profiles;
        ALTER TABLE creator_profiles_legacy RENAME TO creator_profiles;
      `);
    } finally {
      database.close();
    }

    const repaired = initializeDatabase(databasePath);
    assert.equal(repaired.status, 0, `${repaired.stderr}\n${repaired.stdout}`);
    assert.match(repaired.stdout, /\[DB\] Created pre-migration backup:/);
    const migrated = new Database(databasePath);
    try {
      const messagePolicy = migrated.pragma('table_info(creator_profiles)')
        .find((column) => column.name === 'message_policy');
      assert.equal(messagePolicy.dflt_value, "'everyone'");
      assert.deepEqual(migrated.pragma('foreign_key_check'), []);
    } finally {
      migrated.close();
    }

    const repeated = initializeDatabase(databasePath);
    assert.equal(repeated.status, 0, `${repeated.stderr}\n${repeated.stdout}`);
    assert.doesNotMatch(repeated.stdout, /pre-migration backup/);
  } finally {
    cleanupDatabaseFiles(databasePath);
  }
});

test('Settings persistence, blocking, password sessions, and deletion respect account scope', () => {
  const databasePath = path.join(
    __dirname,
    `settings-stage-a-data-${process.pid}-${Date.now()}.db`,
  );

  try {
    const initialized = initializeDatabase(databasePath);
    assert.equal(initialized.status, 0, `${initialized.stderr}\n${initialized.stdout}`);

    const script = `
      const assert = require('node:assert/strict');
      const { db, insertUser, saveCreatorProfile, insertSession, updatePasswordAndDeleteOtherSessions,
        getNotificationPreferences, saveNotificationPreferences, setFaceMatchOptIn,
        isFaceMatchOptedIn, setReferenceImage, getReferenceImage, setCreatorMessagePolicy,
        getFaceMatchState, listClientsWithReferenceImage, cleanupStaleFaceMatchConsent,
        addUserBlock, removeUserBlock, listBlockedUsers, areUsersBlocked,
        hasAcceptedBookingBetween, hasFutureAcceptedBooking, listOwnedFilesForAccount,
        deleteAccount, insertChatUpload, insertCreatorPhoto, insertMessage,
        insertAccountSuspension, findSession } = require(${JSON.stringify(databaseModule)});
      const makeUser = (username, role, spot) => insertUser({
        username, email: username + '@example.test', password_hash: 'test-hash',
        role, spot, phone: '',
      });
      const studentId = makeUser('settings-student', 'client', 'Student One');
      const creatorId = makeUser('settings-creator', 'photographer', 'Creator One');
      const creator = saveCreatorProfile({
        user_id: creatorId, business_name: 'Creator One Studio',
        business_name_key: 'creator one studio', profile_photo: '', category: 'Portrait',
        bio: '', hourly_rate: 10000, accept_bookings: 1, gear: '[]',
      });
      assert.deepEqual(getNotificationPreferences(studentId), {
        messages: true, bookings: true, likes: false, comments: false,
      });
      assert.equal(isFaceMatchOptedIn(studentId), false);
      setReferenceImage(studentId, 'stored-face-data');
      setFaceMatchOptIn(studentId, true);
      assert.equal(isFaceMatchOptedIn(studentId), true);
      assert.equal(getReferenceImage(studentId), 'stored-face-data');
      setFaceMatchOptIn(studentId, true, Date.now(), 'current-v1');
      assert.equal(getFaceMatchState(studentId).consentVersion, 'current-v1');
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(studentId);
      assert.ok(listClientsWithReferenceImage(10, 'current-v1')
        .some((client) => client.id === studentId));
      assert.equal(listClientsWithReferenceImage(10, 'other-v1')
        .some((client) => client.id === studentId), false);
      // Stale consent (>90 days on an old version): reference and AI-match
      // results are removed, the consent record is kept.
      db.prepare(
        'INSERT INTO messages (from_user_id, from_identity_id, sender_name, to_user_id, to_identity_id, recipient_name, text, image_url, ai_match, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1, ?)',
      ).run(creatorId, creator?.identity_id || null, 'Creator One Studio',
        studentId, 'Student One', 'AI found a match!', '/uploads/photo_1.jpg', Date.now());
      assert.equal(cleanupStaleFaceMatchConsent(Date.now(), 'current-v1'), 0);
      assert.equal(getReferenceImage(studentId), 'stored-face-data');
      const staleConsentAt = Date.now() - 91 * 24 * 60 * 60 * 1000;
      db.prepare(
        "UPDATE users SET face_match_consent_at = ?, face_match_consent_version = 'old-v0' WHERE id = ?",
      ).run(staleConsentAt, studentId);
      assert.equal(cleanupStaleFaceMatchConsent(Date.now(), 'current-v1'), 1);
      assert.equal(getReferenceImage(studentId), '');
      assert.equal(getFaceMatchState(studentId).consentVersion, 'old-v0');
      assert.equal(getFaceMatchState(studentId).consentAt, staleConsentAt);
      assert.equal(db.prepare(
        'SELECT COUNT(*) AS c FROM messages WHERE ai_match = 1 AND to_user_id = ?',
      ).get(studentId).c, 0);
      setFaceMatchOptIn(studentId, false);
      assert.equal(getReferenceImage(studentId), '');
      saveNotificationPreferences(studentId, {
        messages: false, bookings: true, likes: true, comments: false,
      });
      assert.deepEqual(getNotificationPreferences(studentId), {
        messages: false, bookings: true, likes: true, comments: false,
      });
      setCreatorMessagePolicy(creatorId, 'accepted_booking_clients');
      assert.equal(
        require(${JSON.stringify(databaseModule)}).findCreatorProfileByUserId(creatorId).message_policy,
        'accepted_booking_clients',
      );

      addUserBlock(studentId, creatorId, Date.now());
      assert.equal(areUsersBlocked(studentId, creatorId), true);
      assert.equal(areUsersBlocked(creatorId, studentId), true);
      assert.deepEqual(listBlockedUsers(studentId), [{
        id: creatorId, displayName: 'Creator One',
      }]);
      assert.deepEqual(listBlockedUsers(creatorId), []);
      removeUserBlock(studentId, creatorId);
      assert.equal(areUsersBlocked(studentId, creatorId), false);

      const now = Date.now();
      insertSession({ id: 'keep-session', user_id: studentId, expires_at: now + 60000 });
      insertSession({ id: 'end-session', user_id: studentId, expires_at: now + 60000 });
      assert.equal(updatePasswordAndDeleteOtherSessions(
        studentId, 'keep-session', 'new-test-hash',
      ), true);
      assert.deepEqual(db.prepare(
        'SELECT id FROM sessions WHERE user_id = ? ORDER BY id',
      ).all(studentId).map(row => row.id), ['keep-session']);

      db.prepare(\`
        INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details, status)
        VALUES (?, ?, '2999-01-01', '12:00', 'Future accepted booking', 'accepted')
      \`).run(studentId, creatorId);
      assert.equal(hasFutureAcceptedBooking(studentId), true);
      assert.equal(hasAcceptedBookingBetween(studentId, creatorId), true);

      const expiringSuspension = insertAccountSuspension({
        user_id: studentId, suspended_by: creatorId, reason: 'test',
        suspended_at: now - 1000, ends_at: now - 1,
      });
      assert.ok(expiringSuspension);
      assert.ok(findSession('keep-session'));
      assert.equal(db.prepare(
        'SELECT status FROM account_suspensions WHERE user_id = ?',
      ).get(studentId).status, 'expired');

      const deleteId = makeUser('settings-delete-target', 'client', 'Delete Target');
      const deleteCreator = saveCreatorProfile({
        user_id: deleteId, business_name: 'Delete Target Studio',
        business_name_key: 'delete target studio', profile_photo: 'avatar_11111111-1111-4111-8111-111111111111.jpg',
        category: 'Portrait', bio: '', hourly_rate: null, accept_bookings: 0, gear: '[]',
      });
      const personalIdentity = db.prepare(
        \"SELECT id FROM profile_identities WHERE account_id = ? AND identity_type = 'personal'\",
      ).get(studentId).id;
      insertCreatorPhoto({
        file_name: 'portfolio_22222222-2222-4222-8222-222222222222.jpg',
        owner_id: deleteId, identity_id: deleteCreator.identity_id, created_at: now,
      });
      insertChatUpload({
        file_name: 'photo_12345.jpg', owner_id: deleteId, created_at: now,
      });
      insertMessage({
        fromId: studentId, fromIdentityId: personalIdentity, senderName: 'Student One',
        toId: deleteId, toIdentityId: deleteCreator.identity_id,
        toName: 'Delete Target Studio', text: 'Will be deleted',
        imageUrl: '/uploads/photo_12345.jpg', time: now,
      });
      db.prepare(\`
        INSERT INTO posts (owner_id, identity_id, identity_type, photo_filename, caption)
        VALUES (?, ?, 'creator', '33333333-3333-4333-8333-333333333333.jpg', 'Owned post')
      \`).run(deleteId, deleteCreator.identity_id);
      db.prepare(\`
        INSERT INTO user_reports (
          reporter_id, reporter_display_name, target_type, target_id,
          target_user_id, target_display_name, reason, snapshot_json, created_at,
          snapshot_expires_at
        ) VALUES (?, 'Student One', 'profile', ?, ?, 'Delete Target',
          'harassment', '{\"snapshot\":\"retained\"}', ?, ?)
      \`).run(studentId, String(deleteId), deleteId, now, now + 90 * 86400000);
      setReferenceImage(deleteId, 'face-data-to-delete');
      const ownedFiles = listOwnedFilesForAccount(deleteId);
      assert.ok(ownedFiles.length >= 4);
      assert.equal(deleteAccount(deleteId), true);
      assert.equal(db.prepare('SELECT 1 FROM users WHERE id = ?').get(deleteId), undefined);
      for (const table of ['messages', 'creator_photos', 'chat_uploads', 'posts', 'sessions']) {
        assert.equal(db.prepare(\`SELECT COUNT(*) AS count FROM \${table} WHERE \` +
          (table === 'messages' ? 'from_user_id = ? OR to_user_id = ?' :
            table === 'creator_photos' || table === 'chat_uploads' || table === 'posts'
              ? 'owner_id = ?' : 'user_id = ?'),
        ).get(...(table === 'messages' ? [deleteId, deleteId] : [deleteId])).count, 0);
      }
      assert.equal(db.prepare(
        'SELECT snapshot_json FROM user_reports WHERE target_user_id = ?',
      ).get(deleteId).snapshot_json, '{\"snapshot\":\"retained\"}');
      assert.deepEqual(db.pragma('foreign_key_check'), []);

      const adminId = makeUser('settings-admin', 'admin', 'Admin');
      assert.equal(deleteAccount(adminId), false);
      console.log(JSON.stringify({ ok: true, ownedFiles: ownedFiles.length, reportRetained: true }));
      db.close();
    `;
    const result = runDatabaseScript(databasePath, script);
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    assert.deepEqual(JSON.parse(result.stdout.trim()), {
      ok: true,
      ownedFiles: 4,
      reportRetained: true,
    });
  } finally {
    cleanupDatabaseFiles(databasePath);
  }
});
