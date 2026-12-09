'use strict';

const fs = require('node:fs');
const path = require('node:path');

function cleanupDatabaseArtifacts(databasePath) {
  const directory = path.dirname(databasePath);
  const baseName = path.basename(databasePath);
  const backupPrefix = `${baseName}.`;
  for (const name of fs.readdirSync(directory)) {
    const isDatabase = name === baseName ||
      name === `${baseName}-wal` ||
      name === `${baseName}-shm`;
    const isBackup = name.startsWith(backupPrefix) && name.endsWith('.bak');
    if (isDatabase || isBackup) {
      fs.rmSync(path.join(directory, name), { force: true });
    }
  }
}

function cleanupTestDatabaseArtifacts(testDirectory) {
  const artifactPattern = /\.db$|\.db-shm$|\.db-wal$|\.db\..*\.bak$/;
  for (const entry of fs.readdirSync(testDirectory, { withFileTypes: true })) {
    if (entry.isFile() && artifactPattern.test(entry.name)) {
      fs.rmSync(path.join(testDirectory, entry.name), { force: true });
    }
  }
}

module.exports = {
  cleanupDatabaseArtifacts,
  cleanupTestDatabaseArtifacts,
};
