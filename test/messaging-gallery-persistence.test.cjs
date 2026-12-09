'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

const root = path.join(__dirname, '..');
const databaseModule = path.join(root, 'db.js');

function initializeDatabase(databasePath) {
  return spawnSync(process.execPath, [
    '-e',
    `require(${JSON.stringify(databaseModule)}).db.close();`,
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
}

function runDatabaseScript(databasePath, source) {
  return spawnSync(process.execPath, ['-e', source], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GPC_DB_PATH: databasePath },
  });
}

test('messaging and gallery migration backs up, checks keys, and survives process restart', () => {
  const databasePath = path.join(
    __dirname,
    `messaging-gallery-${process.pid}-${Date.now()}.db`,
  );
  let backupPath;
  const photoFile = `portfolio_${crypto.randomUUID()}.jpg`;
  const chatFile = `portfolio_${crypto.randomUUID()}.jpg`;

  try {
    const initialized = initializeDatabase(databasePath);
    assert.equal(initialized.status, 0, initialized.stderr);

    const database = new Database(databasePath);
    try {
      database.exec(`
        DROP TABLE chat_uploads;
        DROP TABLE creator_photos;
        DROP TABLE messages;
        DELETE FROM schema_migrations WHERE name = 'messaging_gallery_v1';
      `);
    } finally {
      database.close();
    }

    const migrated = initializeDatabase(databasePath);
    assert.equal(migrated.status, 0, migrated.stderr);
    backupPath = migrated.stdout.match(
      /\[DB\] Created pre-migration backup: (.+)\r?\n/,
    )?.[1];
    assert.ok(backupPath, migrated.stdout);
    assert.equal(fs.existsSync(backupPath), true);

    const backup = new Database(backupPath);
    try {
      assert.equal(backup.prepare(`
        SELECT COUNT(*) AS count FROM sqlite_master
        WHERE type = 'table' AND name IN ('messages', 'creator_photos', 'chat_uploads')
      `).get().count, 0);
    } finally {
      backup.close();
    }

    const migratedDatabase = new Database(databasePath);
    try {
      assert.equal(migratedDatabase.prepare(`
        SELECT COUNT(*) AS count FROM schema_migrations
        WHERE name = 'messaging_gallery_v1'
      `).get().count, 1);
      for (const table of ['messages', 'creator_photos', 'chat_uploads']) {
        assert.equal(migratedDatabase.prepare(
          `SELECT COUNT(*) AS count FROM ${table}`,
        ).get().count, 0);
      }
      assert.deepEqual(migratedDatabase.pragma('foreign_key_check'), []);
    } finally {
      migratedDatabase.close();
    }

    const repeat = initializeDatabase(databasePath);
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.doesNotMatch(repeat.stdout, /pre-migration backup/);

    const seedScript = `
      const { db, insertMessage, insertCreatorPhoto, insertChatUpload } =
        require(${JSON.stringify(databaseModule)});
      const studentId = Number(db.prepare(
        "INSERT INTO users (username, email, email_verified, password_hash, role, spot) " +
        "VALUES ('persist-student', 'persist-student@example.test', 1, 'hash', 'client', 'Student')"
      ).run().lastInsertRowid);
      const studentIdentityId = Number(db.prepare(
        "INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'personal')"
      ).run(studentId).lastInsertRowid);
      const creatorId = Number(db.prepare(
        "INSERT INTO users (username, email, email_verified, password_hash, role, spot) " +
        "VALUES ('persist-creator', 'persist-creator@example.test', 1, 'hash', 'photographer', 'Creator')"
      ).run().lastInsertRowid);
      db.prepare(
        "INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'personal')"
      ).run(creatorId);
      const creatorIdentityId = Number(db.prepare(
        "INSERT INTO profile_identities (account_id, identity_type) VALUES (?, 'creator')"
      ).run(creatorId).lastInsertRowid);
      db.prepare(
        "INSERT INTO creator_profiles (identity_id, user_id, business_name, business_name_key, " +
        "profile_photo, category, bio, hourly_rate, accept_bookings, gear) " +
        "VALUES (?, ?, 'Persistent Studio', 'persistent studio', '', 'Portrait', '', NULL, 0, '[]')"
      ).run(creatorIdentityId, creatorId);
      const message = insertMessage({
        fromId: studentId,
        fromIdentityId: studentIdentityId,
        senderName: 'Student',
        toId: creatorId,
        toIdentityId: creatorIdentityId,
        toName: 'Persistent Studio',
        text: 'Message survives restart',
        imageUrl: ${JSON.stringify(`/uploads/${chatFile}`)},
        time: 1700000000000,
      });
      insertCreatorPhoto({
        file_name: ${JSON.stringify(photoFile)},
        owner_id: creatorId,
        identity_id: creatorIdentityId,
        created_at: 1700000001000,
      });
      insertChatUpload({
        file_name: ${JSON.stringify(chatFile)},
        owner_id: studentId,
        created_at: 1700000002000,
      });
      console.log(JSON.stringify({ messageId: message.id, studentId, creatorId, creatorIdentityId }));
      db.close();
    `;
    const seeded = runDatabaseScript(databasePath, seedScript);
    assert.equal(seeded.status, 0, seeded.stderr);
    const ids = JSON.parse(seeded.stdout.trim());

    const verifyScript = `
      const {
        db, findMessageById, listCreatorPhotosForOwner, findChatUploadByFileName,
        addUserBlock, removeUserBlock, listMessagesForUser, listMessagesBetween,
        listMessagesWithImageForUser,
      } = require(${JSON.stringify(databaseModule)});
      const message = findMessageById(${ids.messageId});
      const creatorPhotos = listCreatorPhotosForOwner(${ids.creatorId});
      const chatUpload = findChatUploadByFileName(${JSON.stringify(chatFile)});
      const studentMessages = listMessagesForUser(${ids.studentId});
      const creatorMessages = listMessagesForUser(${ids.creatorId});
      if (studentMessages.length !== 1 || creatorMessages.length !== 1) {
        throw new Error('Unblocked participants should see the stored message.');
      }
      if (listMessagesWithImageForUser(
        ${JSON.stringify('/uploads/' + chatFile)}, ${ids.studentId},
      )[0]?.toId !== ${ids.creatorId}) {
        throw new Error('The image conversation participants should be available for access checks.');
      }
      for (const [blockerId, blockedId] of [
        [${ids.studentId}, ${ids.creatorId}],
        [${ids.creatorId}, ${ids.studentId}],
      ]) {
        addUserBlock(blockerId, blockedId);
        if (listMessagesForUser(${ids.studentId}).length !== 0 ||
            listMessagesForUser(${ids.creatorId}).length !== 0 ||
            listMessagesBetween(${ids.studentId}, ${ids.creatorId}).length !== 0) {
          throw new Error('A block in either direction should hide the conversation.');
        }
        removeUserBlock(blockerId, blockedId);
        if (listMessagesForUser(${ids.studentId}).length !== 1 ||
            listMessagesForUser(${ids.creatorId}).length !== 1) {
          throw new Error('Unblocking should restore the stored conversation.');
        }
      }
      console.log(JSON.stringify({ message, creatorPhotos, chatUpload }));
      db.close();
    `;
    const reopened = runDatabaseScript(databasePath, verifyScript);
    assert.equal(reopened.status, 0, reopened.stderr);
    const persisted = JSON.parse(reopened.stdout.trim());
    assert.equal(persisted.message.text, 'Message survives restart');
    assert.equal(persisted.message.fromId, ids.studentId);
    assert.equal(persisted.message.toId, ids.creatorId);
    assert.equal(persisted.creatorPhotos.length, 1);
    assert.equal(persisted.creatorPhotos[0].file_name, photoFile);
    assert.equal(persisted.creatorPhotos[0].identity_id, ids.creatorIdentityId);
    assert.equal(persisted.chatUpload.file_name, chatFile);
    assert.equal(persisted.chatUpload.owner_id, ids.studentId);
    assert.deepEqual(persisted.creatorPhotos.map((photo) => Object.keys(photo)
      .filter((key) => /latitude|longitude|(^|_)lat($|_)|(^|_)lng($|_)/i.test(key))), [[]]);
  } finally {
    for (const file of [backupPath, databasePath].filter(Boolean)) {
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${file}${suffix}`, { force: true });
      }
    }
    cleanupDatabaseArtifacts(databasePath);
  }
});
