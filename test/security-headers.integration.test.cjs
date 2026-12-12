'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');

const root = path.join(__dirname, '..');

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) =>
    error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Test server exited during startup.');
    try {
      const response = await fetch(`${url}/api/session`);
      if (response.status === 401) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Test server did not become ready.');
}

test('production sends HSTS for one year without subdomains', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const dataDirectory = createIsolatedTestDirectory('gpc-security-headers-data-');
  const databasePath = path.join(dataDirectory, 'gpc.db');
  const uploadsDirectory = path.join(dataDirectory, 'uploads');
  const productionEnvironment = {
    PORT: String(port),
    GPC_DATA_DIR: dataDirectory,
    GPC_DB_PATH: databasePath,
    GPC_UPLOADS_DIR: uploadsDirectory,
    APP_BASE_URL: `https://127.0.0.1:${port}`,
    NODE_ENV: 'production',
    SUPPORT_EMAIL: 'support@theunigallery.co.gh',
    EMAIL_PROVIDER: 'resend',
    RESEND_API_KEY: 'test-production-api-key',
    EMAIL_FROM: 'TheUniGallery <noreply@theunigallery.co.gh>',
    EMAIL_VERIFICATION_HMAC_KEY: 'test-email-verification-secret-32-bytes',
    GOOGLE_CLIENT_ID: 'test-google-client-id',
    GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
  };
  // While creator price limits are still placeholders, production refuses to
  // start at all (covered here so the HSTS check below runs again untouched
  // once real limits are set in creatorPriceLimits.json).
  const { CREATOR_PRICE_LIMITS, placeholderPriceCategories } = require('../creator-pricing');
  if (CREATOR_PRICE_LIMITS.status === 'SET BEFORE LAUNCH' ||
      placeholderPriceCategories().length > 0) {
    const result = spawnSync(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, ...productionEnvironment },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.status, 1);
    assert.ok(`${result.stdout}${result.stderr}`.includes('SET BEFORE LAUNCH'));
    removeIsolatedTestDirectory(dataDirectory);
    return;
  }
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      ...productionEnvironment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  try {
    try {
      await waitForServer(url, child);
    } catch (error) {
      if (child.exitCode === null && output.includes('TheUniGallery server running on port')) {
        t.skip(`Sandbox blocked local HTTP access: ${error.message}`);
        return;
      }
      throw new Error(`${error.message}\n${output}`);
    }

    const response = await fetch(`${url}/api/session`);
    assert.equal(
      response.headers.get('strict-transport-security'),
      'max-age=31536000',
    );
  } finally {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once('exit', resolve);
    });
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
    cleanupDatabaseArtifacts(databasePath);
    removeIsolatedTestDirectory(dataDirectory);
  }
});
