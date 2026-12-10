'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function resolveDatabasePath() {
  const configured = process.env.GPC_DB_PATH;
  if (configured) {
    return configured === ':memory:' ? ':memory:' : path.resolve(__dirname, configured);
  }
  return path.join(__dirname, 'gpc.db');
}

function resolveUploadsDir() {
  return process.env.GPC_UPLOADS_DIR
    ? path.resolve(process.env.GPC_UPLOADS_DIR)
    : path.join(__dirname, 'uploads');
}

function resolveBackupRoot() {
  return process.env.GPC_BACKUP_DIR || path.join(__dirname, 'backups');
}

function resolveBackupTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function createBackup(options = {}) {
  const sourceDatabasePath = options.sourceDatabasePath || resolveDatabasePath();
  if (sourceDatabasePath === ':memory:') {
    throw new Error('Refusing to back up an in-memory database.');
  }
  if (!fs.existsSync(sourceDatabasePath)) {
    throw new Error(`Database not found at ${sourceDatabasePath}. Start the server or create the database file first.`);
  }
  const source = new Database(sourceDatabasePath);
  try {
    const backupRoot = options.backupRoot || resolveBackupRoot();
    const backupDir = path.join(backupRoot, `gpc-backup-${options.timestamp || resolveBackupTimestamp()}`);
    await fs.promises.mkdir(backupDir, { recursive: true });
    const databasePath = path.join(backupDir, 'gpc.db');
    await source.backup(databasePath);
    const uploadsDir = options.uploadsDir || resolveUploadsDir();
    if (fs.existsSync(uploadsDir)) {
      fs.cpSync(uploadsDir, path.join(backupDir, 'uploads'), { recursive: true });
    }
    return { backupDir, databasePath, uploadsPath: path.join(backupDir, 'uploads') };
  } finally {
    source.close();
  }
}

async function restoreBackup(options = {}) {
  const backupDir = options.backupDir;
  if (typeof backupDir !== 'string' || backupDir.length === 0) {
    throw new Error('A backup directory is required. Use: node backup-database.cjs --restore <backup-dir>.');
  }
  const backupDatabasePath = path.join(backupDir, 'gpc.db');
  if (!fs.existsSync(backupDatabasePath)) {
    throw new Error(`Backup database not found at ${backupDatabasePath}.`);
  }
  const databasePath = options.databasePath || resolveDatabasePath();
  if (databasePath === ':memory:') {
    throw new Error('Refusing to restore an in-memory database.');
  }
  const backup = new Database(backupDatabasePath);
  try {
    await fs.promises.mkdir(path.dirname(databasePath), { recursive: true });
    // Remove an existing target (and WAL sidecars) so the restore replaces it.
    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${databasePath}${suffix}`;
      if (fs.existsSync(target)) fs.rmSync(target);
    }
    await backup.backup(databasePath);
  } finally {
    backup.close();
  }
  const uploadsDir = options.uploadsDir || resolveUploadsDir();
  const backupUploadsPath = path.join(backupDir, 'uploads');
  if (fs.existsSync(backupUploadsPath)) {
    fs.cpSync(backupUploadsPath, uploadsDir, { recursive: true });
  }
  return { databasePath, uploadsDir };
}

async function main(argv) {
  if (argv[0] === '--restore') {
    if (typeof argv[1] !== 'string' || argv[1].length === 0) {
      throw new Error('Usage: node backup-database.cjs --restore <backup-dir>.');
    }
    const result = await restoreBackup({ backupDir: argv[1] });
    console.log(`[Backup] Restored database to ${result.databasePath}`);
    console.log(`[Backup] Restored uploads to ${result.uploadsDir}`);
    return;
  }
  const result = await createBackup();
  console.log(`[Backup] Created ${result.databasePath}`);
  console.log(`[Backup] Copied uploads to ${result.uploadsPath}`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[Backup] ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}

module.exports = {
  createBackup,
  restoreBackup,
  resolveDatabasePath,
  resolveUploadsDir,
  resolveBackupRoot,
};
