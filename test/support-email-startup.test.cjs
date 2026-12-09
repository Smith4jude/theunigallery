'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('production startup rejects the support email placeholder', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SUPPORT_EMAIL: 'REPLACE_WITH_SUPPORT_EMAIL',
      APP_BASE_URL: 'https://app.example.test',
      GPC_DB_PATH: ':memory:',
    },
    encoding: 'utf8',
    timeout: 5000,
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(
    `${result.stdout}${result.stderr}`,
    /SUPPORT_EMAIL must be configured before starting in production\./,
  );
});

test('non-test startup rejects an in-memory database', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SUPPORT_EMAIL: 'support@example.test',
      APP_BASE_URL: 'https://app.example.test',
      GPC_DB_PATH: ':memory:',
    },
    encoding: 'utf8',
    timeout: 5000,
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(
    `${result.stdout}${result.stderr}`,
    /GPC_DB_PATH=:memory: is only permitted in tests\./,
  );
});
