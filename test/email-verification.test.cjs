'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const {
  EMAIL_VERIFICATION_TTL_MS,
  EmailVerificationError,
  createEmailVerificationService,
} = require('../email-verification');
const {
  EmailServiceError,
  productionEmailConfigurationErrors,
  sendEmail,
} = require('../email-service');
const HMAC_SECRET = 'test-email-verification-hmac-secret-32-bytes';

function createHarness(initialTime = 1_000_000) {
  let now = initialTime;
  let nextCode = '123456';
  let verified = false;
  const records = new Map();
  const pendingRegistrations = new Map();
  const existingEmails = new Set();
  const sentEmails = [];
  let user;
  const db = {
    findEmailVerificationCode(userId) {
      return records.get(userId) || null;
    },
    findByEmail(email) {
      return existingEmails.has(email.toLowerCase()) ? { email } : null;
    },
    upsertEmailVerificationCode(record) {
      records.set(record.user_id, { ...record, attempts: 0 });
    },
    setPendingUserEmail(userId, email, timestamp) {
      if (userId !== user.id) return 0;
      user.email = email;
      records.set(userId, {
        user_id: userId,
        code_hash: 'invalidated',
        salt: 'invalidated',
        expires_at: timestamp + EMAIL_VERIFICATION_TTL_MS,
        attempts: 5,
        last_sent_at: timestamp,
      });
      return 1;
    },
    consumeEmailVerificationAttempt(userId, timestamp, maxAttempts) {
      const record = records.get(userId);
      if (!record) return { status: 'missing' };
      if (record.expires_at <= timestamp) {
        records.delete(userId);
        return { status: 'expired' };
      }
      if (record.attempts >= maxAttempts) return { status: 'exhausted' };
      record.attempts += 1;
      return { status: 'ready', code: { ...record } };
    },
    markEmailVerified(userId) {
      if (!records.has(userId)) return 0;
      records.delete(userId);
      verified = true;
      return 1;
    },
    updatePendingRegistrationCode(record) {
      const current = pendingRegistrations.get(record.flow_token_hash);
      if (!current) return 0;
      Object.assign(current, record, { attempts: 0 });
      return 1;
    },
    touchPendingRegistrationSend(flowTokenHash, timestamp) {
      const registration = pendingRegistrations.get(flowTokenHash);
      if (!registration) return 0;
      registration.last_sent_at = timestamp;
      return 1;
    },
    updatePendingRegistrationEmail(flowTokenHash, email, existingEmail) {
      const registration = pendingRegistrations.get(flowTokenHash);
      if (!registration) return 0;
      Object.assign(registration, {
        email,
        existing_email: existingEmail ? 1 : 0,
        code_hash: null,
        salt: null,
        code_expires_at: null,
        attempts: 0,
        last_sent_at: null,
      });
      return 1;
    },
    findPendingRegistrationByFlowTokenHash(flowTokenHash) {
      return pendingRegistrations.get(flowTokenHash) || null;
    },
    consumePendingRegistrationAttempt(flowTokenHash, timestamp, maxAttempts) {
      const registration = pendingRegistrations.get(flowTokenHash);
      if (!registration) return { status: 'missing' };
      if (registration.expires_at <= timestamp) return { status: 'expired' };
      if (registration.existing_email !== 1 &&
          (!registration.code_hash || registration.code_expires_at <= timestamp)) {
        return { status: 'expired' };
      }
      if (registration.attempts >= maxAttempts) return { status: 'exhausted' };
      registration.attempts += 1;
      return { status: 'ready', registration: { ...registration } };
    },
    completePendingRegistration(flowTokenHash, expectedCodeHash) {
      const registration = pendingRegistrations.get(flowTokenHash);
      if (!registration || registration.existing_email === 1 ||
          registration.code_hash !== expectedCodeHash) return null;
      pendingRegistrations.delete(flowTokenHash);
      return 42;
    },
  };
  const service = createEmailVerificationService({
    db,
    sendEmail: async (message) => sentEmails.push(message),
    now: () => now,
    generateCode: () => nextCode,
    hmacSecret: HMAC_SECRET,
  });
  user = { id: 7, email: 'person@example.test', email_verified: 0 };

  return {
    db,
    service,
    sentEmails,
    records,
    pendingRegistrations,
    user,
    addPendingRegistration(registration) {
      pendingRegistrations.set(registration.flow_token_hash, registration);
    },
    addExistingEmail(email) {
      existingEmails.add(email.toLowerCase());
    },
    setNow(value) { now = value; },
    setCode(value) { nextCode = value; },
    isVerified() { return verified; },
  };
}

test('verification code is hashed, expires in ten minutes, and accepts only the correct code', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');

  const record = harness.records.get(harness.user.id);
  assert.equal(record.expires_at - record.last_sent_at, EMAIL_VERIFICATION_TTL_MS);
  assert.match(record.code_hash, /^hmac-sha256:[a-f0-9]{64}$/);
  assert.notEqual(record.code_hash, '123456');
  assert.deepEqual(Object.keys(record).sort(), [
    'attempts',
    'code_hash',
    'expires_at',
    'last_sent_at',
    'salt',
    'user_id',
  ]);

  await assert.rejects(
    harness.service.verifyCode(harness.user.id, '654321'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_WRONG',
  );
  assert.equal(await harness.service.verifyCode(harness.user.id, '123456'), true);
  assert.equal(harness.isVerified(), true);
  assert.equal(harness.records.has(harness.user.id), false);
});

test('verification HMACs require the configured secret and reject a different secret', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');
  const otherService = createEmailVerificationService({
    db: harness.db,
    sendEmail: async () => {},
    now: () => 1_000_000,
    hmacSecret: 'different-test-email-verification-secret-32-bytes',
  });
  await assert.rejects(
    otherService.verifyCode(harness.user.id, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_WRONG',
  );
  assert.equal(await harness.service.verifyCode(harness.user.id, '123456'), true);

  const missingSecretService = createEmailVerificationService({
    db: harness.db,
    sendEmail: async () => {},
    now: () => 1_000_000,
    hmacSecret: 'too-short',
  });
  await assert.rejects(
    missingSecretService.sendCode({ ...harness.user, id: 8 }, '127.0.0.1'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_HASH_SECRET_NOT_CONFIGURED',
  );
});

test('pending registrations verify into an account only after the correct code', async () => {
  const harness = createHarness();
  const flowToken = 'pending-registration-token';
  const flowTokenHash = crypto.createHash('sha256').update(flowToken).digest('hex');
  const registration = {
    email: 'new-person@example.test',
    flow_token_hash: flowTokenHash,
    existing_email: 0,
    code_hash: null,
    salt: null,
    code_expires_at: null,
    attempts: 0,
    last_sent_at: null,
    expires_at: 1_000_000 + 24 * 60 * 60 * 1000,
  };
  harness.addPendingRegistration(registration);
  await harness.service.sendPendingRegistrationCode(registration, '127.0.0.1');
  assert.match(registration.code_hash, /^hmac-sha256:[a-f0-9]{64}$/);
  assert.equal(harness.sentEmails[0].to, registration.email);
  await assert.rejects(
    harness.service.verifyPendingRegistration(flowToken, '654321'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_WRONG',
  );
  assert.equal(
    await harness.service.verifyPendingRegistration(flowToken, '123456'),
    42,
  );
  assert.equal(harness.pendingRegistrations.has(flowTokenHash), false);
});

test('existing-email registration notices never include a verification code', async () => {
  const harness = createHarness();
  const flowToken = 'duplicate-registration-token';
  const flowTokenHash = crypto.createHash('sha256').update(flowToken).digest('hex');
  const registration = {
    email: 'existing-person@example.test',
    flow_token_hash: flowTokenHash,
    existing_email: 1,
    code_hash: null,
    salt: null,
    code_expires_at: null,
    attempts: 0,
    last_sent_at: null,
    expires_at: 1_000_000 + 24 * 60 * 60 * 1000,
  };
  harness.addPendingRegistration(registration);
  await harness.service.sendPendingRegistrationCode(registration, '127.0.0.1');
  assert.equal(harness.sentEmails.length, 1);
  assert.equal(harness.sentEmails[0].to, registration.email);
  assert.equal('verificationCode' in harness.sentEmails[0], false);
  assert.equal('html' in harness.sentEmails[0], false);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(
      harness.service.verifyPendingRegistration(flowToken, '123456'),
      (error) => error instanceof EmailVerificationError &&
        error.code === 'EMAIL_CODE_WRONG',
    );
  }
  await assert.rejects(
    harness.service.verifyPendingRegistration(flowToken, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_ATTEMPTS_EXCEEDED',
  );
});

test('changing a pending registration email invalidates its old code and sends to the new address', async () => {
  const harness = createHarness();
  const flowToken = 'change-pending-registration-email';
  const flowTokenHash = crypto.createHash('sha256').update(flowToken).digest('hex');
  const registration = {
    email: 'old-pending@example.test',
    flow_token_hash: flowTokenHash,
    existing_email: 0,
    code_hash: null,
    salt: null,
    code_expires_at: null,
    attempts: 0,
    last_sent_at: null,
    expires_at: 1_000_000 + 24 * 60 * 60 * 1000,
  };
  harness.addPendingRegistration(registration);
  await harness.service.sendPendingRegistrationCode(registration, '127.0.0.1');

  harness.setNow(1_060_000);
  harness.setCode('654321');
  const result = await harness.service.changePendingRegistrationEmail(
    registration,
    'new-pending@example.test',
    '127.0.0.1',
  );
  assert.deepEqual(result, { cooldownSeconds: 60 });
  assert.equal(registration.email, 'new-pending@example.test');
  assert.equal(harness.sentEmails[1].to, 'new-pending@example.test');
  await assert.rejects(
    harness.service.verifyPendingRegistration(flowToken, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_WRONG',
  );
  assert.equal(
    await harness.service.verifyPendingRegistration(flowToken, '654321'),
    42,
  );
});

test('expired verification codes are rejected and removed', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');
  harness.setNow(1_000_000 + EMAIL_VERIFICATION_TTL_MS);

  await assert.rejects(
    harness.service.verifyCode(harness.user.id, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_EXPIRED',
  );
  assert.equal(harness.records.has(harness.user.id), false);
});

test('a verification code allows at most five attempts', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(
      harness.service.verifyCode(
        harness.user.id,
        attempt === 0 ? 'not-a-code' : '654321',
      ),
      (error) => error instanceof EmailVerificationError &&
        (error.code === 'EMAIL_CODE_WRONG' || error.code === 'EMAIL_CODE_INVALID'),
    );
  }
  await assert.rejects(
    harness.service.verifyCode(harness.user.id, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_ATTEMPTS_EXCEEDED',
  );
  assert.equal(harness.records.get(harness.user.id).attempts, 5);
});

test('resend cooldown is enforced and a successfully sent code replaces the old code', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');

  await assert.rejects(
    harness.service.sendCode(harness.user, '127.0.0.1'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_RESEND_COOLDOWN' &&
      error.retryAfterSeconds === 60,
  );

  harness.setNow(1_060_000);
  harness.setCode('654321');
  await harness.service.sendCode(harness.user, '127.0.0.1');
  assert.equal(harness.sentEmails.length, 2);
  await assert.rejects(
    harness.service.verifyCode(harness.user.id, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_WRONG',
  );
  assert.equal(await harness.service.verifyCode(harness.user.id, '654321'), true);
});

test('resend remains cooldown-limited when last_sent_at is missing after restart', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');
  delete harness.records.get(harness.user.id).last_sent_at;

  const restartedService = createEmailVerificationService({
    db: harness.db,
    sendEmail: async (message) => harness.sentEmails.push(message),
    now: () => 1_030_000,
    generateCode: () => '654321',
    hmacSecret: HMAC_SECRET,
  });

  await assert.rejects(
    restartedService.sendCode(harness.user, '127.0.0.1'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_RESEND_COOLDOWN' &&
      error.retryAfterSeconds === 30,
  );
  assert.equal(harness.sentEmails.length, 1);
});

test('changing an unverified email uses the same cooldown and replaces the old code', async () => {
  const harness = createHarness();
  await harness.service.sendCode(harness.user, '127.0.0.1');

  await assert.rejects(
    harness.service.changeEmail(harness.user, 'new@example.test', '127.0.0.1'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_RESEND_COOLDOWN',
  );
  assert.equal(harness.user.email, 'person@example.test');

  harness.setNow(1_060_000);
  harness.setCode('654321');
  await harness.service.changeEmail(
    harness.user,
    'new@example.test',
    '127.0.0.1',
  );
  assert.equal(harness.user.email, 'new@example.test');
  assert.equal(harness.sentEmails[1].to, 'new@example.test');
  await assert.rejects(
    harness.service.verifyCode(harness.user.id, '123456'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CODE_WRONG',
  );
  assert.equal(await harness.service.verifyCode(harness.user.id, '654321'), true);
});

test('changing a verified email is rejected', async () => {
  const harness = createHarness();
  harness.user.email_verified = 1;
  await assert.rejects(
    harness.service.changeEmail(harness.user, 'new@example.test', '127.0.0.1'),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_CHANGE_NOT_ALLOWED',
  );
});

test('verification sends are capped at five per hour per account and IP', async () => {
  const accountHarness = createHarness();
  for (let index = 0; index < 5; index += 1) {
    await accountHarness.service.sendCode(
      accountHarness.user,
      `192.0.2.${index + 1}`,
    );
    accountHarness.setNow(1_060_000 + index * 60_000);
  }
  await assert.rejects(
    accountHarness.service.sendCode(
      accountHarness.user,
      '192.0.2.10',
    ),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_SEND_RATE_LIMITED',
  );

  const ipHarness = createHarness();
  for (let index = 0; index < 5; index += 1) {
    await ipHarness.service.sendCode(
      { ...ipHarness.user, id: index + 1 },
      '198.51.100.10',
    );
    ipHarness.setNow(1_060_000 + index * 60_000);
  }
  await assert.rejects(
    ipHarness.service.sendCode(
      { ...ipHarness.user, id: 6 },
      '198.51.100.10',
    ),
    (error) => error instanceof EmailVerificationError &&
      error.code === 'EMAIL_SEND_RATE_LIMITED',
  );
});

test('email delivery requires server-side configuration and does not call a provider otherwise', async () => {
  let called = false;
  await assert.rejects(
    sendEmail(
      { to: 'person@example.test', subject: 'Test', text: 'not logged' },
      { EMAIL_PROVIDER: '', RESEND_API_KEY: '', EMAIL_FROM: '' },
      async () => { called = true; },
    ),
    (error) => error instanceof EmailServiceError &&
      error.code === 'EMAIL_NOT_CONFIGURED',
  );
  assert.equal(called, false);
});

test('Resend reports missing settings without logging credential values', async () => {
  const logs = [];
  let called = false;
  const missingSettings = [
    {
      env: {
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: '',
        EMAIL_FROM: 'TheUniGallery <noreply@example.test>',
      },
      missing: 'RESEND_API_KEY',
      secret: 'noreply@example.test',
    },
    {
      env: {
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 'private-resend-key',
        EMAIL_FROM: '',
      },
      missing: 'EMAIL_FROM',
      secret: 'private-resend-key',
    },
  ];

  for (const settings of missingSettings) {
    await assert.rejects(
      sendEmail(
        { to: 'person@example.test', subject: 'Test', text: 'Code' },
        { NODE_ENV: 'development', ...settings.env },
        async () => { called = true; },
        (entry) => logs.push(entry),
      ),
      (error) => error instanceof EmailServiceError &&
        error.code === 'EMAIL_NOT_CONFIGURED' &&
        error.message.includes(settings.missing) &&
        !error.message.includes(settings.secret),
    );
  }

  assert.equal(called, false);
  assert.deepEqual(logs, []);
});

test('development console fallback logs the recipient and code when no provider is set', async () => {
  const logs = [];
  const message = {
    to: 'test@ug.edu.gh',
    subject: 'Verify',
    text: 'Code',
    verificationCode: '123456',
    requestIp: '192.0.2.1',
  };
  const result = await sendEmail(
    message,
    {
      NODE_ENV: 'development',
      EMAIL_PROVIDER: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
    },
    async () => { throw new Error('Provider must not be called.'); },
    (entry) => logs.push(entry),
  );
  assert.deepEqual(result, { developmentOnly: true });
  assert.deepEqual(logs, [
    '[EMAIL] Verification code for test@ug.edu.gh: 123456',
  ]);

  const partialConfigurationLogs = [];
  await sendEmail(
    message,
    {
      NODE_ENV: 'development',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'configured-key',
      EMAIL_FROM: '',
    },
    async () => { throw new Error('Provider must not be called.'); },
    (entry) => partialConfigurationLogs.push(entry),
  );
  assert.deepEqual(partialConfigurationLogs, [
    '[EMAIL] Verification code for test@ug.edu.gh: 123456',
  ]);
  assert.doesNotMatch(partialConfigurationLogs.join('\n'), /configured-key/);
});

test('production never prints codes or reset links when delivery is misconfigured', async () => {
  const logs = [];
  const messages = [{
    to: 'private@example.test',
    subject: 'Verify',
    text: 'Code',
    verificationCode: '123456',
    requestIp: '127.0.0.1',
  }, {
    to: 'private@example.test',
    subject: 'Reset',
    text: 'Reset email body',
    resetLink: 'https://app.example.test/reset-password?token=secret-token',
  }];
  for (const message of messages) {
    await assert.rejects(
      sendEmail(
        message,
        { NODE_ENV: 'production', EMAIL_PROVIDER: 'resend' },
        async () => { throw new Error('Provider must not be called.'); },
        (entry) => logs.push(entry),
      ),
      (error) => error instanceof EmailServiceError &&
        error.code === 'EMAIL_NOT_CONFIGURED',
    );
  }
  assert.deepEqual(logs, []);
});

test('development prints only a reset link when Resend credentials are unavailable', async () => {
  const logs = [];
  const resetLink = 'https://app.example.test/reset-password?token=secret-token';
  const result = await sendEmail(
    {
      to: 'person@example.test',
      subject: 'Reset',
      text: `Reset email body: ${resetLink}`,
      resetLink,
    },
    {
      NODE_ENV: 'development',
      EMAIL_PROVIDER: '',
      RESEND_API_KEY: 'configured-key',
      EMAIL_FROM: '',
    },
    async () => { throw new Error('Provider must not be called.'); },
    (entry) => logs.push(entry),
  );
  assert.deepEqual(result, { developmentOnly: true });
  assert.deepEqual(logs, [`[EMAIL] Password reset link: ${resetLink}`]);
  assert.doesNotMatch(logs.join('\n'), /Reset email body|person@example\.test|configured-key/);
});

test('automated tests use the mock provider without logging or network requests', async () => {
  const logs = [];
  let called = false;
  const result = await sendEmail(
    {
      to: 'person@example.test',
      subject: 'Verify',
      text: 'Code',
      html: '<p>Code</p>',
      verificationCode: '123456',
      requestIp: '127.0.0.1',
    },
    { NODE_ENV: 'test', EMAIL_PROVIDER: 'mock' },
    async () => { called = true; },
    (entry) => logs.push(entry),
  );
  assert.deepEqual(result, { mocked: true });
  assert.equal(called, false);
  assert.deepEqual(logs, []);
});

test('mock verification codes are logged only when a test opts in', async () => {
  const logs = [];
  await sendEmail(
    {
      to: 'private@example.test',
      subject: 'Verify',
      text: 'Code',
      verificationCode: '123456',
    },
    {
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'mock',
      GPC_TEST_LOG_EMAIL_CODES: 'true',
    },
    async () => {},
    (entry) => logs.push(entry),
  );
  assert.deepEqual(logs, ['[TEST] Email verification code: 123456']);
  assert.doesNotMatch(logs.join('\n'), /private@example\.test/);
});

test('configured email delivery sends both text and HTML bodies', async () => {
  let requestBody;
  let requestHeaders;
  await sendEmail(
    {
      to: 'person@example.test',
      subject: 'Verify',
      text: 'Plain text',
      html: '<p>HTML</p>',
    },
    {
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'test-api-key',
      EMAIL_FROM: 'TheUniGallery <noreply@example.test>',
    },
    async (_url, options) => {
      requestBody = JSON.parse(options.body);
      requestHeaders = options.headers;
      return { ok: true };
    },
  );
  assert.equal(requestBody.text, 'Plain text');
  assert.equal(requestBody.html, '<p>HTML</p>');
  assert.equal(requestBody.from, 'onboarding@resend.dev');
  assert.equal(requestHeaders.Authorization, 'Bearer test-api-key');
});

test('production delivery uses the configured fixed sender', async () => {
  let requestBody;
  await sendEmail(
    {
      to: 'person@example.test',
      subject: 'Verify',
      text: 'Plain text',
      verificationCode: '123456',
    },
    {
      NODE_ENV: 'production',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'production-api-key',
      EMAIL_FROM: 'TheUniGallery <verify@theunigallery.co.gh>',
    },
    async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { ok: true };
    },
  );
  assert.equal(requestBody.from, 'TheUniGallery <verify@theunigallery.co.gh>');
});

test('production email configuration rejects missing credentials and unsafe senders', () => {
  assert.deepEqual(
    productionEmailConfigurationErrors({
      NODE_ENV: 'production',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
    }),
    ['RESEND_API_KEY is required.', 'EMAIL_FROM is required.'],
  );
  assert.deepEqual(
    productionEmailConfigurationErrors({
      NODE_ENV: 'production',
      RESEND_API_KEY: 'configured-key',
      EMAIL_FROM: 'TheUniGallery <onboarding@resend.dev>',
    }),
    ['EMAIL_FROM must not use a test sender or test domain. Set ALLOW_TEST_EMAIL_SENDER=true to temporarily allow resend.dev for testing.'],
  );
  assert.deepEqual(
    productionEmailConfigurationErrors({
      NODE_ENV: 'production',
      RESEND_API_KEY: 'configured-key',
      EMAIL_FROM: 'TheUniGallery <verify@gmail.com>',
    }),
    ['EMAIL_FROM must use a non-free-mail domain.'],
  );
  assert.deepEqual(
    productionEmailConfigurationErrors({
      NODE_ENV: 'production',
      RESEND_API_KEY: 'configured-key',
      EMAIL_FROM: 'TheUniGallery <verify@theunigallery.co.gh>',
    }),
    [],
  );
});
