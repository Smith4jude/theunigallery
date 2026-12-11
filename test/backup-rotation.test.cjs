'use strict';

process.env.GPC_DB_PATH = ':memory:';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const test = require('node:test');
const {
  createBackup,
  pruneBackupFolders,
  resolveBackupKeep,
} = require('../backup-database.cjs');
const {
  cleanupOldMigrationBackups,
} = require('../db');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;

test('nightly backup rotation keeps only the newest N folders', async () => {
  const sourceDirectory = createIsolatedTestDirectory('gpc-rotation-source-');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-rotation-uploads-');
  const backupRoot = createIsolatedTestDirectory('gpc-rotation-root-');
  try {
    const sourceDatabasePath = path.join(sourceDirectory, 'gpc.db');
    const source = new Database(sourceDatabasePath);
    source.exec('CREATE TABLE rotation_probe (id INTEGER PRIMARY KEY)');
    source.close();
    fs.writeFileSync(path.join(uploadsDirectory, 'probe.txt'), 'x');

    const timestamps = [
      '2026-01-01T00-00-00-000Z',
      '2026-01-02T00-00-00-000Z',
      '2026-01-03T00-00-00-000Z',
      '2026-01-04T00-00-00-000Z',
    ];
    let lastResult;
    for (const timestamp of timestamps) {
      lastResult = await createBackup({
        sourceDatabasePath,
        backupRoot,
        uploadsDir: uploadsDirectory,
        timestamp,
        keepCount: 2,
      });
    }
    assert.deepEqual(lastResult.removedBackups, ['gpc-backup-2026-01-02T00-00-00-000Z']);
    assert.deepEqual(
      fs.readdirSync(backupRoot).sort(),
      ['gpc-backup-2026-01-03T00-00-00-000Z', 'gpc-backup-2026-01-04T00-00-00-000Z'],
    );

    // An unrelated folder is never touched.
    fs.mkdirSync(path.join(backupRoot, 'keep-me'));
    const removed = await pruneBackupFolders(backupRoot, 1);
    assert.deepEqual(removed, ['gpc-backup-2026-01-03T00-00-00-000Z']);
    assert.ok(fs.existsSync(path.join(backupRoot, 'keep-me')));
    assert.ok(fs.existsSync(path.join(backupRoot, 'gpc-backup-2026-01-04T00-00-00-000Z')));

    assert.equal(resolveBackupKeep({}), 14);
    assert.equal(resolveBackupKeep({ keepCount: '3' }), 3);
    assert.throws(() => resolveBackupKeep({ keepCount: 0 }), /GPC_BACKUP_KEEP must be a positive integer/);
    assert.throws(() => resolveBackupKeep({ keepCount: 'many' }), /GPC_BACKUP_KEEP must be a positive integer/);
  } finally {
    removeIsolatedTestDirectory(sourceDirectory);
    removeIsolatedTestDirectory(uploadsDirectory);
    removeIsolatedTestDirectory(backupRoot);
  }
});

test('pre-migration .bak cleanup deletes copies older than 90 days, even the newest', () => {
  const directory = createIsolatedTestDirectory('gpc-bak-prune-');
  try {
    const databasePath = path.join(directory, 'gpc.db');
    fs.writeFileSync(databasePath, 'db');
    const now = Date.now();
    const makeBackup = (name, ageMs) => {
      const filePath = path.join(directory, name);
      fs.writeFileSync(filePath, 'bak');
      const stamp = new Date(now - ageMs);
      fs.utimesSync(filePath, stamp, stamp);
      return filePath;
    };
    const oldest = makeBackup('gpc.db.2020-01-01T00-00-00-000Z.bak', 100 * DAY_MS);
    const secondOldest = makeBackup('gpc.db.2020-01-02T00-00-00-000Z.bak', 95 * DAY_MS);
    const withinWindow = makeBackup('gpc.db.2020-01-03T00-00-00-000Z.bak', 40 * DAY_MS);
    const newest = makeBackup('gpc.db.2020-01-04T00-00-00-000Z.bak', 10 * DAY_MS);
    const unrelated = path.join(directory, 'other.txt');
    fs.writeFileSync(unrelated, 'keep');

    const removed = cleanupOldMigrationBackups(databasePath, now);
    assert.deepEqual(removed, [secondOldest, oldest]);
    assert.ok(fs.existsSync(newest));
    assert.ok(fs.existsSync(withinWindow));
    assert.ok(!fs.existsSync(secondOldest));
    assert.ok(!fs.existsSync(oldest));
    assert.ok(fs.existsSync(unrelated));
    assert.ok(fs.existsSync(databasePath));

    // A lone backup older than 90 days is deleted too: there is no
    // keep-the-newest exception.
    const loneDirectory = createIsolatedTestDirectory('gpc-bak-prune-lone-');
    try {
      const loneDatabasePath = path.join(loneDirectory, 'gpc.db');
      fs.writeFileSync(loneDatabasePath, 'db');
      const loneBackup = path.join(loneDirectory, 'gpc.db.2020-01-01T00-00-00-000Z.bak');
      fs.writeFileSync(loneBackup, 'bak');
      const loneStamp = new Date(now - 120 * DAY_MS);
      fs.utimesSync(loneBackup, loneStamp, loneStamp);
      assert.deepEqual(cleanupOldMigrationBackups(loneDatabasePath, now), [loneBackup]);
      assert.ok(!fs.existsSync(loneBackup));
    } finally {
      removeIsolatedTestDirectory(loneDirectory);
    }
  } finally {
    removeIsolatedTestDirectory(directory);
  }
});
