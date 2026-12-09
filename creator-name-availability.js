'use strict';

const CREATOR_NAME_MIN_LENGTH = 2;
const CREATOR_NAME_MAX_LENGTH = 60;
const RESERVED_CREATOR_NAMES = new Set([
  'admin',
  'administrator',
  'help',
  'moderator',
  'official',
  'root',
  'staff',
  'support',
  'system',
  'theunigallery',
  'verified',
]);

function normalizeCreatorName(value) {
  if (typeof value !== 'string') return null;
  const businessName = value.trim();
  const length = Array.from(businessName).length;
  const key = businessName.normalize('NFKC').toLocaleLowerCase('en-US');
  if (length < CREATOR_NAME_MIN_LENGTH || length > CREATOR_NAME_MAX_LENGTH ||
      RESERVED_CREATOR_NAMES.has(key)) {
    return null;
  }
  return { businessName, key };
}

function creatorBusinessNameAvailable(value, userId, isAvailable) {
  const normalized = normalizeCreatorName(value);
  if (!normalized) return false;
  return Boolean(isAvailable(normalized.key, userId));
}

module.exports = {
  CREATOR_NAME_MAX_LENGTH,
  CREATOR_NAME_MIN_LENGTH,
  RESERVED_CREATOR_NAMES,
  creatorBusinessNameAvailable,
  normalizeCreatorName,
};
