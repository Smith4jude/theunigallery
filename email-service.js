'use strict';

const net = require('node:net');

class EmailServiceError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'EmailServiceError';
    this.code = code;
  }
}

function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const normalized = address.trim().toLowerCase().replace(/^::ffff:/, '');
  if (net.isIP(normalized) === 4) return normalized.startsWith('127.');
  return normalized === '::1';
}

async function sendEmail(
  { to, subject, text, html, verificationCode },
  env = process.env,
  fetchImpl = fetch,
  log = console.info,
) {
  const provider = typeof env.EMAIL_PROVIDER === 'string'
    ? env.EMAIL_PROVIDER.trim().toLowerCase()
    : '';
  const apiKey = typeof env.RESEND_API_KEY === 'string' ? env.RESEND_API_KEY.trim() : '';
  const from = typeof env.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';

  if (provider === 'mock') {
    if (env.NODE_ENV === 'test') {
      if (env.GPC_TEST_LOG_EMAIL_CODES === 'true' &&
          /^\d{6}$/.test(verificationCode || '')) {
        log(`[TEST] Email verification code: ${verificationCode}`);
      }
      return { mocked: true };
    }
    throw new EmailServiceError('EMAIL_PROVIDER_UNSUPPORTED');
  }

  if (!provider || !apiKey || !from) {
    if (env.NODE_ENV === 'development' && !provider && !apiKey && !from &&
        /^\d{6}$/.test(verificationCode || '')) {
      log(`[EMAIL] Verification code for ${to}: ${verificationCode}`);
      return { developmentOnly: true };
    }
    const missing = [];
    if (!provider) missing.push('EMAIL_PROVIDER');
    if (!apiKey) missing.push('RESEND_API_KEY');
    if (!from) missing.push('EMAIL_FROM');
    throw new EmailServiceError(
      'EMAIL_NOT_CONFIGURED',
      `Email configuration is incomplete. Set ${missing.join(', ')}.`,
    );
  }
  if (provider !== 'resend') {
    throw new EmailServiceError('EMAIL_PROVIDER_UNSUPPORTED');
  }

  let response;
  try {
    response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to,
        subject,
        text,
        ...(typeof html === 'string' ? { html } : {}),
      }),
    });
  } catch {
    throw new EmailServiceError('EMAIL_DELIVERY_FAILED');
  }

  if (!response.ok) throw new EmailServiceError('EMAIL_DELIVERY_FAILED');
}

module.exports = { EmailServiceError, isLoopbackAddress, sendEmail };
