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

const DEFAULT_BACKUP_KEEP = 14;

function resolveBackupKeep(options = {}) {
  const raw = options.keepCount ?? process.env.GPC_BACKUP_KEEP;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_BACKUP_KEEP;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error('GPC_BACKUP_KEEP must be a positive integer.');
  }
  return parsed;
}

// Keeps the newest `keepCount` gpc-backup-* folders (names sort
// chronologically) and deletes the rest. Returns the removed folder names.
async function pruneBackupFolders(backupRoot, keepCount) {
  const keep = resolveBackupKeep({ keepCount });
  let entries;
  try {
    entries = await fs.promises.readdir(backupRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const folders = entries
    .filter((entry) => entry.isDirectory() &&
      !entry.isSymbolicLink() &&
      entry.name.startsWith('gpc-backup-'))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const removed = folders.slice(keep);
  for (const name of removed) {
    await fs.promises.rm(path.join(backupRoot, name), { recursive: true, force: true });
  }
  return removed;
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
    const removedBackups = await pruneBackupFolders(
      backupRoot,
      resolveBackupKeep(options),
    );
    return {
      backupDir,
      databasePath,
      uploadsPath: path.join(backupDir, 'uploads'),
      removedBackups,
    };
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
  resolveBackupKeep,
  pruneBackupFolders,
};
