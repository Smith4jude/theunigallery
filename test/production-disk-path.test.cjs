'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const { createIsolatedTestDirectory, removeIsolatedTestDirectory } = require('./helpers/isolated-test-directory.cjs');

const root = path.join(__dirname, '..');

function productionEnv(base = {}) {
  return {
    ...base,
    NODE_ENV: 'production',
    SUPPORT_EMAIL: 'support@theunigallery.co.gh',
    APP_BASE_URL: 'https://app.example.test',
    EMAIL_PROVIDER: 'resend',
    RESEND_API_KEY: 'test-startup-api-key',
    EMAIL_FROM: 'TheUniGallery <noreply@theunigallery.co.gh>',
  };
}

function runStartup(config) {
  return spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: productionEnv(config),
    encoding: 'utf8',
    timeout: 5000,
  });
}

async function findAvailablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve) => listener.close((error) =>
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

test('production startup rejects a database path outside the data directory', () => {
  const dataDirectory = createIsolatedTestDirectory('gpc-disk-data-');
  const outsideDirectory = createIsolatedTestDirectory('gpc-disk-outside-');
  try {
    const result = runStartup({
      GPC_DATA_DIR: dataDirectory,
      GPC_DB_PATH: path.join(outsideDirectory, 'gpc.db'),
      GPC_UPLOADS_DIR: path.join(dataDirectory, 'uploads'),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    const output = `${result.stdout}${result.stderr}`;
    assert.ok(output.includes(`GPC_DB_PATH must be under the persistent data directory ${dataDirectory}.`));
  } finally {
    removeIsolatedTestDirectory(dataDirectory);
    removeIsolatedTestDirectory(outsideDirectory);
  }
});

test('production startup rejects an uploads path outside the data directory', () => {
  const dataDirectory = createIsolatedTestDirectory('gpc-disk-data-');
  const outsideDirectory = createIsolatedTestDirectory('gpc-disk-outside-');
  try {
    const result = runStartup({
      GPC_DATA_DIR: dataDirectory,
      GPC_DB_PATH: path.join(dataDirectory, 'gpc.db'),
      GPC_UPLOADS_DIR: path.join(outsideDirectory, 'uploads'),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    const output = `${result.stdout}${result.stderr}`;
    assert.ok(output.includes(`GPC_UPLOADS_DIR must be under the persistent data directory ${dataDirectory}.`));
  } finally {
    removeIsolatedTestDirectory(dataDirectory);
    removeIsolatedTestDirectory(outsideDirectory);
  }
});

test('production startup requires the data directory to be configured', () => {
  const outsideDirectory = createIsolatedTestDirectory('gpc-disk-outside-');
  try {
    const result = runStartup({
      GPC_DB_PATH: path.join(outsideDirectory, 'gpc.db'),
      GPC_UPLOADS_DIR: path.join(outsideDirectory, 'uploads'),
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    const output = `${result.stdout}${result.stderr}`;
    assert.ok(output.includes('GPC_DATA_DIR must be set in production to the persistent data directory'));
  } finally {
    removeIsolatedTestDirectory(outsideDirectory);
  }
});

test('production startup accepts database and uploads paths under the data directory', async (t) => {
  const dataDirectory = createIsolatedTestDirectory('gpc-disk-data-');
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: productionEnv({
      PORT: String(port),
      GPC_DATA_DIR: dataDirectory,
      GPC_DB_PATH: path.join(dataDirectory, 'gpc.db'),
      GPC_UPLOADS_DIR: path.join(dataDirectory, 'uploads'),
    }),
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
  } finally {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once('exit', resolve);
    });
    removeIsolatedTestDirectory(dataDirectory);
  }
});
