'use strict';

const net = require('node:net');
const RESEND_TEST_SENDER = 'onboarding@resend.dev';
const FREE_EMAIL_DOMAINS = new Set([
  'aol.com',
  'fastmail.com',
  'gmail.com',
  'gmx.com',
  'gmx.net',
  'googlemail.com',
  'hey.com',
  'hotmail.com',
  'icloud.com',
  'live.com',
  'mac.com',
  'mail.com',
  'me.com',
  'msn.com',
  'pm.me',
  'proton.me',
  'protonmail.com',
  'tuta.com',
  'tutanota.com',
  'outlook.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yandex.com',
  'yandex.ru',
  'zoho.com',
]);
const RESERVED_TEST_DOMAINS = new Set([
  'example.com',
  'example.net',
  'example.org',
  'invalid',
  'localhost',
  'test',
]);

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

function emailAddressFromSender(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return '';
  const sender = value.trim();
  const formattedAddress = /^(?:[^<>]*?)<([^<>\s]+)>$/.exec(sender);
  const address = formattedAddress ? formattedAddress[1] : sender;
  return /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(address)
    ? address.toLowerCase()
    : '';
}

function productionEmailConfigurationErrors(env = process.env) {
  if (env.NODE_ENV !== 'production') return [];
  const errors = [];
  const apiKey = typeof env.RESEND_API_KEY === 'string'
    ? env.RESEND_API_KEY.trim()
    : '';
  const from = typeof env.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';
  const provider = typeof env.EMAIL_PROVIDER === 'string'
    ? env.EMAIL_PROVIDER.trim().toLowerCase()
    : '';

  if (!apiKey) errors.push('RESEND_API_KEY is required.');
  if (!from) errors.push('EMAIL_FROM is required.');
  if (provider && provider !== 'resend') {
    errors.push('EMAIL_PROVIDER must be resend when set.');
  }

  const address = emailAddressFromSender(from);
  if (from && !address) {
    errors.push('EMAIL_FROM must contain one valid sender address.');
  } else if (address) {
    const domain = address.slice(address.lastIndexOf('@') + 1);
    const allowTestSender = env.ALLOW_TEST_EMAIL_SENDER === 'true';
    if ((domain === 'resend.dev' || domain.endsWith('.resend.dev') ||
        RESERVED_TEST_DOMAINS.has(domain) ||
        [...RESERVED_TEST_DOMAINS].some((testDomain) =>
          domain.endsWith(`.${testDomain}`)))) {
      if (!allowTestSender) {
        errors.push('EMAIL_FROM must not use a test sender or test domain. Set ALLOW_TEST_EMAIL_SENDER=true to temporarily allow resend.dev for testing.');
      }
    } else if ([...FREE_EMAIL_DOMAINS].some((freeDomain) =>
      domain === freeDomain || domain.endsWith(`.${freeDomain}`))) {
      errors.push('EMAIL_FROM must use a non-free-mail domain.');
    }
  }
  return errors;
}

function assertProductionEmailConfiguration(env = process.env) {
  const errors = productionEmailConfigurationErrors(env);
  if (errors.length > 0) {
    throw new Error(`Invalid production email configuration: ${errors.join(' ')}`);
  }
}

async function sendEmail(
  { to, subject, text, html, verificationCode, resetLink },
  env = process.env,
  fetchImpl = fetch,
  log = console.info,
) {
  const configuredProvider = typeof env.EMAIL_PROVIDER === 'string'
    ? env.EMAIL_PROVIDER.trim().toLowerCase()
    : '';
  const provider = configuredProvider ||
    (env.RESEND_API_KEY && env.EMAIL_FROM ? 'resend' : '');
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

  if (provider && provider !== 'resend') {
    throw new EmailServiceError('EMAIL_PROVIDER_UNSUPPORTED');
  }

  if (!apiKey || !from) {
    if (env.NODE_ENV !== 'production') {
      if (/^\d{6}$/.test(verificationCode || '')) {
        log(`[EMAIL] Verification code for ${to}: ${verificationCode}`);
        return { developmentOnly: true };
      } else if (typeof resetLink === 'string' && resetLink) {
        log(`[EMAIL] Password reset link: ${resetLink}`);
        return { developmentOnly: true };
      }
    }
    const missing = [
      ...(!apiKey ? ['RESEND_API_KEY'] : []),
      ...(!from ? ['EMAIL_FROM'] : []),
    ];
    throw new EmailServiceError(
      'EMAIL_NOT_CONFIGURED',
      `Email configuration is incomplete. Set ${missing.join(' and ')}.`,
    );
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
        from: env.NODE_ENV === 'production' ? from : RESEND_TEST_SENDER,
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

module.exports = {
  EmailServiceError,
  assertProductionEmailConfiguration,
  isLoopbackAddress,
  productionEmailConfigurationErrors,
  sendEmail,
};
