'use strict';

const usernameConfig = require('./username-config.json');

function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const nfkc = trimmed.normalize('NFKC');
  return nfkc.toLowerCase();
}

function isReservedUsername(username) {
  if (!username) return false;
  const key = username.normalize('NFKC').toLowerCase();
  // Check exact reserved names
  if (usernameConfig.reservedNames.includes(key)) return true;
  // Check reserved names followed by digits
  for (const reserved of usernameConfig.reservedNames) {
    if (key.startsWith(reserved) && /^\d/.test(key.substring(reserved.length))) {
      return true;
    }
  }
  return false;
}

function validateUsername(username, allowReservedCheck = true) {
  if (username == null) {
    return { valid: false, error: 'Username is required.' };
  }

  const normalized = normalizeUsername(username);
  if (!normalized) {
    return { valid: false, error: 'Username must be a string.' };
  }

  const length = normalized.length;
  if (length < usernameConfig.minLength) {
    return { valid: false, error: usernameConfig.errors.tooShort };
  }
  if (length > usernameConfig.maxLength) {
    return { valid: false, error: usernameConfig.errors.tooLong };
  }

  const charRegex = new RegExp(`^${usernameConfig.allowedChars}$`);
  // Check each character
  for (const char of normalized) {
    if (!charRegex.test(char)) {
      return { valid: false, error: usernameConfig.errors.invalidChars };
    }
  }

  if (allowReservedCheck && isReservedUsername(normalized)) {
    return { valid: false, error: usernameConfig.errors.reserved };
  }

  return { valid: true, normalized };
}

module.exports = {
  normalizeUsername,
  isReservedUsername,
  validateUsername,
};