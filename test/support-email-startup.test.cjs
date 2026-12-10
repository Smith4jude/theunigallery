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
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'test-startup-api-key',
      EMAIL_FROM: 'TheUniGallery <noreply@theunigallery.co.gh>',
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
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'test-startup-api-key',
      EMAIL_FROM: 'TheUniGallery <noreply@theunigallery.co.gh>',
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

test('production startup rejects missing or unsafe Resend configuration without exposing values', () => {
  const cases = [
    {
      EMAIL_FROM: 'TheUniGallery <noreply@theunigallery.co.gh>',
      RESEND_API_KEY: '',
      message: /RESEND_API_KEY is required\./,
    },
    {
      EMAIL_FROM: '',
      RESEND_API_KEY: 'private-test-api-key',
      message: /EMAIL_FROM is required\./,
    },
    {
      EMAIL_FROM: 'TheUniGallery <onboarding@resend.dev>',
      RESEND_API_KEY: 'private-test-api-key',
      message: /EMAIL_FROM must not use a test sender or test domain\./,
    },
    {
      EMAIL_FROM: 'TheUniGallery <verify@gmail.com>',
      RESEND_API_KEY: 'private-test-api-key',
      message: /EMAIL_FROM must use a non-free-mail domain\./,
    },
  ];

  for (const config of cases) {
    const result = spawnSync(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        SUPPORT_EMAIL: 'support@theunigallery.co.gh',
        APP_BASE_URL: 'https://app.example.test',
        GPC_DB_PATH: ':memory:',
        EMAIL_PROVIDER: 'resend',
        EMAIL_FROM: config.EMAIL_FROM,
        RESEND_API_KEY: config.RESEND_API_KEY,
      },
      encoding: 'utf8',
      timeout: 5000,
    });

    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(output, config.message);
    assert.doesNotMatch(output, /private-test-api-key/);
    if (config.EMAIL_FROM) {
      assert.doesNotMatch(output, new RegExp(config.EMAIL_FROM.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  }
});
