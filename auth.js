'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const SESSION_COOKIE = 'gpc_sid';
const PASSWORD_KEY_LENGTH = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new TypeError('Password must be between 8 and 128 characters.');
  }
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, PASSWORD_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password, encodedHash) {
  if (typeof password !== 'string' || typeof encodedHash !== 'string') return false;
  const parts = encodedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nText, rText, pText, saltText, hashText] = parts;
  const n = Number(nText);
  const r = Number(rText);
  const p = Number(pText);
  if (!Number.isSafeInteger(n) || n < 2 || n > 1 << 20 ||
      !Number.isSafeInteger(r) || r < 1 || r > 32 ||
      !Number.isSafeInteger(p) || p < 1 || p > 16 ||
      !/^[a-f0-9]{32,128}$/i.test(saltText) ||
      !/^[a-f0-9]{128}$/i.test(hashText)) {
    return false;
  }

  const expected = Buffer.from(hashText, 'hex');
  try {
    const actual = await scrypt(password, Buffer.from(saltText, 'hex'), expected.length, {
      N: n,
      r,
      p,
      maxmem: 128 * 1024 * 1024,
    });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function newSessionId() {
  return crypto.randomBytes(32).toString('base64url');
}

function parseCookies(header) {
  const cookies = Object.create(null);
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name || Object.prototype.hasOwnProperty.call(cookies, name)) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function setSessionCookie(res, sessionId, ttlMs, rememberMe) {
  const maxAge = rememberMe ? `; Max-Age=${Math.max(0, Math.floor(ttlMs / 1000))}` : '';
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax${secure}${maxAge}`
  );
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secure}; Max-Age=0`
  );
}

function sessionTtl(rememberMe) {
  return (rememberMe === true ? 30 : 1) * DAY_MS;
}

module.exports = {
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  newSessionId,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  sessionTtl,
};
