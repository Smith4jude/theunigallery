'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  creatorBusinessNameAvailable,
  normalizeCreatorName,
} = require('../creator-name-availability');

test('creator name availability normalizes case and whitespace and rejects reserved names', () => {
  const checks = [];
  const dbAvailability = (key, userId) => {
    checks.push({ key, userId });
    return key !== 'known studio';
  };

  assert.equal(creatorBusinessNameAvailable('  Known Studio  ', 7, dbAvailability), false);
  assert.deepEqual(checks[0], { key: 'known studio', userId: 7 });
  assert.equal(creatorBusinessNameAvailable('AVAILABLE Studio', 7, dbAvailability), true);

  for (const reserved of ['admin', 'official', 'verified', 'theunigallery', 'support']) {
    assert.equal(creatorBusinessNameAvailable(reserved, 7, dbAvailability), false);
  }
  assert.equal(normalizeCreatorName(' a '), null);
  assert.equal(normalizeCreatorName('Studio'.repeat(11)), null);
});
