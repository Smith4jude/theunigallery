'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const test = require('node:test');
const { createBackup, restoreBackup } = require('../backup-database.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');

test('backup uses the SQLite online backup API and restore passes integrity_check', async () => {
  const sourceDirectory = createIsolatedTestDirectory('gpc-backup-source-');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-backup-uploads-');
  const backupRoot = createIsolatedTestDirectory('gpc-backup-root-');
  try {
    const sourceDatabasePath = path.join(sourceDirectory, 'gpc.db');
    const sourceDatabase = new Database(sourceDatabasePath);
    sourceDatabase.pragma('journal_mode = WAL');
    sourceDatabase.exec('CREATE TABLE backup_source (id INTEGER PRIMARY KEY, value TEXT)');
    sourceDatabase.prepare('INSERT INTO backup_source (value) VALUES (?)').run('kept');
    sourceDatabase.close();

    fs.mkdirSync(path.join(uploadsDirectory, 'posts'), { recursive: true });
    fs.writeFileSync(path.join(uploadsDirectory, 'posts', 'a.jpg'), 'upload-bytes');

    const result = await createBackup({
      sourceDatabasePath,
      backupRoot,
      uploadsDir: uploadsDirectory,
    });

    assert.ok(fs.existsSync(result.databasePath));
    assert.ok(fs.existsSync(path.join(result.backupDir, 'uploads', 'posts', 'a.jpg')));

    const backedUp = new Database(result.databasePath);
    try {
      assert.equal(backedUp.pragma('integrity_check')[0].integrity_check, 'ok');
      assert.equal(backedUp.prepare('SELECT value FROM backup_source').get().value, 'kept');
    } finally {
      backedUp.close();
    }

    const restoreDirectory = createIsolatedTestDirectory('gpc-backup-restore-');
    try {
      const restoredDatabasePath = path.join(restoreDirectory, 'gpc.db');
      const restoredUploadsDir = path.join(restoreDirectory, 'uploads');
      const restoreResult = await restoreBackup({
        backupDir: result.backupDir,
        databasePath: restoredDatabasePath,
        uploadsDir: restoredUploadsDir,
      });
      assert.equal(restoreResult.databasePath, restoredDatabasePath);
      assert.equal(restoreResult.uploadsDir, restoredUploadsDir);

      const restoredDatabase = new Database(restoredDatabasePath);
      try {
        assert.equal(restoredDatabase.pragma('integrity_check')[0].integrity_check, 'ok');
        assert.equal(restoredDatabase.prepare('SELECT value FROM backup_source').get().value, 'kept');
      } finally {
        restoredDatabase.close();
      }
      assert.ok(fs.existsSync(path.join(restoredUploadsDir, 'posts', 'a.jpg')));
    } finally {
      removeIsolatedTestDirectory(restoreDirectory);
    }
  } finally {
    removeIsolatedTestDirectory(sourceDirectory);
    removeIsolatedTestDirectory(uploadsDirectory);
    removeIsolatedTestDirectory(backupRoot);
  }
});
