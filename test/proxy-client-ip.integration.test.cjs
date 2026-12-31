'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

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

function register(url, { clientIp, forwardedFor, realIp } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (clientIp) headers['CF-Connecting-IP'] = clientIp;
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  if (realIp) headers['X-Real-IP'] = realIp;
  return fetch(`${url}/register`, {
    method: 'POST',
    headers,
    body: '{}',
  });
}

test('CF-Connecting-IP becomes the client IP when TRUST_PROXY_HEADER is set', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(
    root,
    `proxy-client-ip-${process.pid}-${Date.now()}.db`,
  );
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'test-email-verification-secret-32-bytes',
      TRUSTED_PROXY_IPS: '',
      TRUST_PROXY_HEADER: 'cf-connecting-ip',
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

    const clientIp = '198.51.100.10';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await register(url, { clientIp });
      assert.notEqual(response.status, 429);
    }
    const limited = await register(url, { clientIp });
    assert.equal(limited.status, 429);

    const spoofedForwardedFor = await register(url, {
      clientIp,
      forwardedFor: '192.0.2.200',
    });
    assert.equal(spoofedForwardedFor.status, 429);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await register(url, {
        clientIp: `203.0.113.${attempt + 1}`,
      });
      assert.notEqual(response.status, 429);
    }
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
  }
});

test('X-Real-IP becomes the client IP when TRUST_PROXY_HEADER is set for Railway', async (t) => {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const databasePath = path.join(
    root,
    `proxy-client-ip-real-${process.pid}-${Date.now()}.db`,
  );
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      APP_BASE_URL: url,
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'test-email-verification-secret-32-bytes',
      TRUSTED_PROXY_IPS: '',
      TRUST_PROXY_HEADER: 'x-real-ip',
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

    const realIp = '198.51.100.40';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await register(url, { realIp });
      assert.notEqual(response.status, 429);
    }
    const limited = await register(url, { realIp });
    assert.equal(limited.status, 429);

    const spoofedForwardedFor = await register(url, {
      realIp,
      forwardedFor: '192.0.2.200',
    });
    assert.equal(spoofedForwardedFor.status, 429);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await register(url, {
        realIp: `203.0.113.${attempt + 1}`,
      });
      assert.notEqual(response.status, 429);
    }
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
  }
});
