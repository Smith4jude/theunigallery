'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const EMAIL_VERIFICATION_TTL_MS = 10 * 60 * 1000;
const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;
const EMAIL_VERIFICATION_SEND_WINDOW_MS = 60 * 60 * 1000;
const PENDING_REGISTRATION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EMAIL_VERIFICATION_SENDS_PER_HOUR = 5;
const MAX_EMAIL_VERIFICATION_ATTEMPTS = 5;
const VERIFICATION_HASH_LENGTH = 32;
const HMAC_HASH_PREFIX = 'hmac-sha256:';

class EmailVerificationError extends Error {
  constructor(code, retryAfterSeconds = 0) {
    super(code);
    this.name = 'EmailVerificationError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function pruneBucket(bucket, now) {
  for (const [key, timestamps] of bucket) {
    const recent = timestamps.filter(
      (timestamp) => now - timestamp < EMAIL_VERIFICATION_SEND_WINDOW_MS,
    );
    if (recent.length) bucket.set(key, recent);
    else bucket.delete(key);
  }
}

function recentCount(bucket, key, now) {
  return (bucket.get(key) || []).filter(
    (timestamp) => now - timestamp < EMAIL_VERIFICATION_SEND_WINDOW_MS,
  ).length;
}

function generateVerificationCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function buildVerificationEmail(code) {
  // Add a verification link here once app deep-link routing is available.
  return {
    subject: 'Verify your TheUniGallery email',
    text: `Your verification code is ${code}. It expires in 10 minutes.`,
    html: `<p>Your TheUniGallery verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>`,
  };
}

async function hashVerificationCode(code, secret, salt = crypto.randomBytes(16)) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    throw new EmailVerificationError('EMAIL_HASH_SECRET_NOT_CONFIGURED');
  }
  const hash = crypto.createHmac('sha256', secret)
    .update(salt)
    .update('\0')
    .update(code)
    .digest();
  return { hash: `${HMAC_HASH_PREFIX}${hash.toString('hex')}`, salt: salt.toString('hex') };
}

async function matchesVerificationCode(code, record, secret) {
  if (typeof record.code_hash !== 'string' ||
      !/^[a-f0-9]{32}$/i.test(record.salt)) return false;
  const salt = Buffer.from(record.salt, 'hex');
  let actualHash;
  let expectedHash;

  if (record.code_hash.startsWith(HMAC_HASH_PREFIX)) {
    if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
      throw new EmailVerificationError('EMAIL_HASH_SECRET_NOT_CONFIGURED');
    }
    actualHash = crypto.createHmac('sha256', secret)
      .update(salt)
      .update('\0')
      .update(code)
      .digest();
    expectedHash = Buffer.from(record.code_hash.slice(HMAC_HASH_PREFIX.length), 'hex');
  } else if (/^[a-f0-9]{64}$/i.test(record.code_hash)) {
    actualHash = await scrypt(code, salt, VERIFICATION_HASH_LENGTH, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    });
    expectedHash = Buffer.from(record.code_hash, 'hex');
  } else {
    return false;
  }

  return expectedHash.length === actualHash.length &&
    crypto.timingSafeEqual(actualHash, expectedHash);
}

function createEmailVerificationService({
  db,
  sendEmail,
  now = Date.now,
  generateCode = generateVerificationCode,
  hmacSecret = process.env.EMAIL_VERIFICATION_HMAC_KEY,
}) {
  const accountSendTimes = new Map();
  const ipSendTimes = new Map();
  const registrationNoticeLastSent = new Map();

  function consumeSendAllowance(accountKey, ip, timestamp, lastSentAt) {
    const accountTimes = accountSendTimes.get(accountKey) || [];
    const lastAccountSendAt = accountTimes.reduce(
      (latest, sentAt) => Math.max(latest, sentAt),
      0,
    );
    const lastKnownSendAt = Math.max(
      Number.isFinite(lastSentAt) ? lastSentAt : 0,
      lastAccountSendAt,
    );
    if (lastKnownSendAt > 0) {
      const retryAfterSeconds = Math.ceil(
        (lastKnownSendAt + EMAIL_VERIFICATION_RESEND_COOLDOWN_MS - timestamp) / 1000,
      );
      if (retryAfterSeconds > 0) {
        throw new EmailVerificationError('EMAIL_RESEND_COOLDOWN', retryAfterSeconds);
      }
    }

    const ipKey = typeof ip === 'string' && ip ? ip : 'unknown';
    if (recentCount(accountSendTimes, accountKey, timestamp) >=
        MAX_EMAIL_VERIFICATION_SENDS_PER_HOUR ||
        recentCount(ipSendTimes, ipKey, timestamp) >=
        MAX_EMAIL_VERIFICATION_SENDS_PER_HOUR) {
      throw new EmailVerificationError(
        'EMAIL_SEND_RATE_LIMITED',
        Math.ceil(EMAIL_VERIFICATION_SEND_WINDOW_MS / 1000),
      );
    }

    accountSendTimes.set(accountKey, [
      ...(accountSendTimes.get(accountKey) || []).filter(
        (sentAt) => timestamp - sentAt < EMAIL_VERIFICATION_SEND_WINDOW_MS,
      ),
      timestamp,
    ]);
    ipSendTimes.set(ipKey, [
      ...(ipSendTimes.get(ipKey) || []).filter(
        (sentAt) => timestamp - sentAt < EMAIL_VERIFICATION_SEND_WINDOW_MS,
      ),
      timestamp,
    ]);
  }

  async function deliverCode(user, ip, timestamp, persistCode) {
    const code = generateCode();
    const { hash, salt } = await hashVerificationCode(code, hmacSecret);
    await sendEmail({
      to: user.email,
      ...buildVerificationEmail(code),
      verificationCode: code,
      requestIp: ip,
    });
    if (persistCode({ hash, salt, timestamp }) !== 1) {
      throw new EmailVerificationError('EMAIL_VERIFY_STATE_CHANGED');
    }
  }

  async function sendCode(user, ip) {
    if (!user || !Number.isSafeInteger(user.id) || !user.email) {
      throw new EmailVerificationError('EMAIL_REQUIRED');
    }
    if (user.email_verified === 1 || user.emailVerified === true) {
      return { alreadyVerified: true, cooldownSeconds: 0 };
    }

    const timestamp = now();
    const existing = db.findEmailVerificationCode(user.id);
    let storedLastSentAt = existing?.last_sent_at;
    if (existing && !Number.isFinite(storedLastSentAt)) {
      storedLastSentAt = Number.isFinite(existing.expires_at) &&
        existing.expires_at > EMAIL_VERIFICATION_TTL_MS
        ? existing.expires_at - EMAIL_VERIFICATION_TTL_MS
        : timestamp;
    }
    consumeSendAllowance(
      `account:${user.id}`,
      ip,
      timestamp,
      storedLastSentAt,
    );
    await deliverCode(user, ip, timestamp, ({ hash, salt, timestamp: sentAt }) => {
      db.upsertEmailVerificationCode({
        user_id: user.id,
        code_hash: hash,
        salt,
        expires_at: sentAt + EMAIL_VERIFICATION_TTL_MS,
        last_sent_at: sentAt,
      });
      return 1;
    });
    return { alreadyVerified: false, cooldownSeconds: 60 };
  }

  async function sendPendingRegistrationCode(registration, ip) {
    if (!registration?.email || !registration.flow_token_hash) {
      throw new EmailVerificationError('EMAIL_REQUIRED');
    }
    const timestamp = now();
    const accountKey = `pending:${registration.email.trim().toLowerCase()}`;
    if (registration.existing_email === 1) {
      await sendRegistrationNotice(registration.email, ip, {
        accountKey,
        lastSentAt: registration.last_sent_at,
        persistSentAt: () => db.touchPendingRegistrationSend(
          registration.flow_token_hash,
          timestamp,
        ),
      });
      return { cooldownSeconds: 60 };
    }
    consumeSendAllowance(
      accountKey,
      ip,
      timestamp,
      registration.last_sent_at,
    );
    await deliverCode(
      { email: registration.email },
      ip,
      timestamp,
      ({ hash, salt, timestamp: sentAt }) => db.updatePendingRegistrationCode({
        flow_token_hash: registration.flow_token_hash,
        code_hash: hash,
        salt,
        code_expires_at: sentAt + EMAIL_VERIFICATION_TTL_MS,
        last_sent_at: sentAt,
      }),
    );
    return { cooldownSeconds: 60 };
  }

  async function sendRegistrationNotice(
    email,
    ip,
    { accountKey, lastSentAt, persistSentAt, allowanceConsumed = false } = {},
  ) {
    const timestamp = now();
    const emailKey = email.trim().toLowerCase();
    const rateLimitKey = accountKey || `notice:${emailKey}`;
    const previousSentAt = lastSentAt ?? registrationNoticeLastSent.get(rateLimitKey);
    if (!allowanceConsumed) {
      consumeSendAllowance(rateLimitKey, ip, timestamp, previousSentAt);
    }
    await sendEmail({
      to: email,
      subject: 'TheUniGallery registration notice',
      text: 'Someone tried to register with your email address. If this was you, you can ignore this message. If not, secure your email account.',
    });
    registrationNoticeLastSent.set(rateLimitKey, timestamp);
    if (persistSentAt && persistSentAt() !== 1) {
      throw new EmailVerificationError('EMAIL_VERIFY_STATE_CHANGED');
    }
  }

  async function changePendingRegistrationEmail(registration, email, ip) {
    if (!registration?.email || !registration.flow_token_hash) {
      throw new EmailVerificationError('EMAIL_REQUIRED');
    }
    if (typeof email !== 'string' || !email || email === registration.email) {
      throw new EmailVerificationError('EMAIL_CHANGE_INVALID');
    }
    const timestamp = now();
    consumeSendAllowance(
      `pending:${registration.email.trim().toLowerCase()}`,
      ip,
      timestamp,
      registration.last_sent_at,
    );
    const existingEmail = Boolean(db.findByEmail(email));
    if (db.updatePendingRegistrationEmail(
      registration.flow_token_hash,
      email,
      existingEmail,
    ) !== 1) {
      throw new EmailVerificationError('EMAIL_CHANGE_NOT_ALLOWED');
    }
    const updated = db.findPendingRegistrationByFlowTokenHash(
      registration.flow_token_hash,
    );
    if (!updated) throw new EmailVerificationError('EMAIL_CHANGE_NOT_ALLOWED');
    if (updated.existing_email === 1) {
      await sendRegistrationNotice(email, ip, {
        accountKey: `pending:${registration.email.trim().toLowerCase()}`,
        lastSentAt: timestamp,
        allowanceConsumed: true,
        persistSentAt: () => db.touchPendingRegistrationSend(
          updated.flow_token_hash,
          timestamp,
        ),
      });
      return { cooldownSeconds: 60 };
    }
    await deliverCode({ email }, ip, timestamp, ({ hash, salt, timestamp: sentAt }) =>
      db.updatePendingRegistrationCode({
        flow_token_hash: updated.flow_token_hash,
        code_hash: hash,
        salt,
        code_expires_at: sentAt + EMAIL_VERIFICATION_TTL_MS,
        last_sent_at: sentAt,
      }));
    return { cooldownSeconds: 60 };
  }

  async function changeEmail(user, email, ip) {
    if (!user || !Number.isSafeInteger(user.id) || !user.email) {
      throw new EmailVerificationError('EMAIL_REQUIRED');
    }
    if (user.email_verified === 1 || user.emailVerified === true) {
      throw new EmailVerificationError('EMAIL_CHANGE_NOT_ALLOWED');
    }
    if (typeof email !== 'string' || !email || email === user.email) {
      throw new EmailVerificationError('EMAIL_CHANGE_INVALID');
    }

    const timestamp = now();
    const existing = db.findEmailVerificationCode(user.id);
    consumeSendAllowance(
      `account:${user.id}`,
      ip,
      timestamp,
      existing?.last_sent_at,
    );
    if (db.setPendingUserEmail(user.id, email, timestamp) !== 1) {
      throw new EmailVerificationError('EMAIL_CHANGE_NOT_ALLOWED');
    }
    await deliverCode(
      { ...user, email, email_verified: 0 },
      ip,
      timestamp,
      ({ hash, salt, timestamp: sentAt }) => {
        db.upsertEmailVerificationCode({
          user_id: user.id,
          code_hash: hash,
          salt,
          expires_at: sentAt + EMAIL_VERIFICATION_TTL_MS,
          last_sent_at: sentAt,
        });
        return 1;
      },
    );
    return { alreadyVerified: false, cooldownSeconds: 60 };
  }

  async function verifyCode(userId, code) {
    const attempt = db.consumeEmailVerificationAttempt(
      userId,
      now(),
      MAX_EMAIL_VERIFICATION_ATTEMPTS,
    );
    if (attempt.status === 'missing') {
      throw new EmailVerificationError('EMAIL_CODE_MISSING');
    }
    if (attempt.status === 'expired') {
      throw new EmailVerificationError('EMAIL_CODE_EXPIRED');
    }
    if (attempt.status !== 'ready') {
      throw new EmailVerificationError('EMAIL_CODE_ATTEMPTS_EXCEEDED');
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      throw new EmailVerificationError('EMAIL_CODE_INVALID');
    }
    if (!(await matchesVerificationCode(code, attempt.code, hmacSecret))) {
      throw new EmailVerificationError('EMAIL_CODE_WRONG');
    }
    if (db.markEmailVerified(userId, attempt.code.code_hash) !== 1) {
      throw new EmailVerificationError('EMAIL_VERIFY_STATE_CHANGED');
    }
    return true;
  }

  async function verifyPendingRegistration(flowToken, code) {
    const tokenHash = crypto.createHash('sha256').update(flowToken).digest('hex');
    const timestamp = now();
    const attempt = db.consumePendingRegistrationAttempt(
      tokenHash,
      timestamp,
      MAX_EMAIL_VERIFICATION_ATTEMPTS,
    );
    if (attempt.status === 'missing') {
      throw new EmailVerificationError('EMAIL_CODE_MISSING');
    }
    if (attempt.status === 'expired') {
      throw new EmailVerificationError('EMAIL_CODE_EXPIRED');
    }
    if (attempt.status !== 'ready') {
      throw new EmailVerificationError('EMAIL_CODE_ATTEMPTS_EXCEEDED');
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      throw new EmailVerificationError('EMAIL_CODE_INVALID');
    }
    if (!(await matchesVerificationCode(code, attempt.registration, hmacSecret))) {
      throw new EmailVerificationError('EMAIL_CODE_WRONG');
    }
    const userId = db.completePendingRegistration(
      tokenHash,
      attempt.registration.code_hash,
      timestamp,
    );
    if (!userId) throw new EmailVerificationError('EMAIL_VERIFY_STATE_CHANGED');
    return userId;
  }

  function pruneRateLimits() {
    const timestamp = now();
    pruneBucket(accountSendTimes, timestamp);
    pruneBucket(ipSendTimes, timestamp);
    for (const [key, sentAt] of registrationNoticeLastSent) {
      if (timestamp - sentAt >= EMAIL_VERIFICATION_SEND_WINDOW_MS) {
        registrationNoticeLastSent.delete(key);
      }
    }
  }

  return {
    sendCode,
    sendPendingRegistrationCode,
    sendRegistrationNotice,
    changePendingRegistrationEmail,
    changeEmail,
    verifyCode,
    verifyPendingRegistration,
    pruneRateLimits,
  };
}

module.exports = {
  EMAIL_VERIFICATION_TTL_MS,
  EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  PENDING_REGISTRATION_TTL_MS,
  MAX_EMAIL_VERIFICATION_ATTEMPTS,
  MAX_EMAIL_VERIFICATION_SENDS_PER_HOUR,
  EmailVerificationError,
  createEmailVerificationService,
};
