'use strict';

const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 32;
const USERNAME_ALLOWED_PATTERN = /^[a-z0-9_.-]+$/;

const RESERVED_USERNAMES = Object.freeze([
  'admin',
  'administrator',
  'support',
  'moderator',
  'mod',
  'staff',
  'help',
  'root',
  'system',
  'theunigallery',
  'theunigallery_support',
]);

const RESERVED_USERNAME_PREFIXES = Object.freeze([
  'admin',
  'administrator',
  'support',
  'moderator',
  'mod',
  'staff',
  'help',
  'root',
  'system',
  'theunigallery',
  'theunigallery_support',
]);

function normalizeUsername(value) {
  if (typeof value !== 'string') return '';
  return value.trim().normalize('NFKC').toLowerCase();
}

function isReservedUsername(normalized) {
  if (RESERVED_USERNAMES.includes(normalized)) return true;
  return RESERVED_USERNAME_PREFIXES.some((prefix) => {
    if (!normalized.startsWith(prefix)) return false;
    const suffix = normalized.slice(prefix.length);
    return suffix.length > 0 && /^\d+$/.test(suffix);
  });
}

function describeInvalidUsernameCharacter(char) {
  if (/\s/.test(char)) return "Spaces aren't allowed.";
  if (char === '@') return '"@" isn\'t allowed in usernames.';
  if (/[A-Z]/.test(char)) return null; // should be normalized before validation
  if (!/[a-z0-9_.-]/.test(char)) {
    return `"${char}" isn't allowed. Use lowercase letters, numbers, dots, underscores, or hyphens.`;
  }
  return null;
}

function validateUsername(value) {
  const raw = typeof value === 'string' ? value : '';
  const normalized = normalizeUsername(raw);

  if (!normalized) {
    return { ok: false, normalized, error: 'Username is required.' };
  }
  if (normalized.length < USERNAME_MIN_LENGTH || normalized.length > USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      normalized,
      error: `Username must be ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} characters.`,
    };
  }

  for (const char of normalized) {
    if (USERNAME_ALLOWED_PATTERN.test(char)) continue;
    if (/\s/.test(char)) {
      return { ok: false, normalized, error: "Spaces aren't allowed." };
    }
    return {
      ok: false,
      normalized,
      error: `"${char}" isn't allowed. Use lowercase letters, numbers, dots, underscores, or hyphens.`,
    };
  }

  if (!USERNAME_ALLOWED_PATTERN.test(normalized)) {
    // Should not happen given the per-char check, but keep a safe fallback.
    return {
      ok: false,
      normalized,
      error: 'Use lowercase letters, numbers, dots, underscores, or hyphens.',
    };
  }

  if (isReservedUsername(normalized)) {
    return { ok: false, normalized, error: "That name isn't available." };
  }

  return { ok: true, normalized, error: null };
}

function suggestUsernames(normalized, isTaken) {
  const base = (normalized || '').replace(/[^a-z0-9_.-]/g, '').slice(0, 20) || 'user';
  const candidates = [];
  for (let i = 1; i <= 999 && candidates.length < 12; i += 1) {
    const suffix = String(i);
    const next = (base.slice(0, USERNAME_MAX_LENGTH - suffix.length) + suffix).slice(0, USERNAME_MAX_LENGTH);
    candidates.push(next);
  }
  const out = [];
  for (const candidate of candidates) {
    const v = validateUsername(candidate);
    if (!v.ok) continue;
    if (isTaken(v.normalized)) continue;
    if (!out.includes(v.normalized)) out.push(v.normalized);
    if (out.length >= 3) break;
  }
  return out;
}

module.exports = {
  USERNAME_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  RESERVED_USERNAMES,
  normalizeUsername,
  isReservedUsername,
  validateUsername,
  suggestUsernames,
};
