'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

process.env.GPC_DB_PATH = ':memory:';
const store = require('../db');

test('legacy sessions stay age-gated until their confirmation is recorded', () => {
  const userId = Number(store.insertUser({
    username: 'legacy-age-user',
    email: 'legacy-age-user@example.test',
    password_hash: 'test-hash',
    role: 'client',
    spot: 'Personal',
    phone: '',
  }));
  store.insertSession({
    id: 'legacy-age-session',
    user_id: userId,
    expires_at: Date.now() + 60_000,
  });

  assert.equal(store.findByLoginIdentifier('legacy-age-user').age_confirmed_at, null);
  assert.equal(store.findSession('legacy-age-session').user.age_confirmed_at, null);

  const confirmedAt = Date.now();
  assert.equal(store.confirmUserAge(userId, confirmedAt), 1);
  assert.equal(store.confirmUserAge(userId, confirmedAt + 1), 0);
  assert.equal(
    store.findByLoginIdentifier('legacy-age-user').age_confirmed_at,
    confirmedAt,
  );
  assert.equal(
    store.findSession('legacy-age-session').user.age_confirmed_at,
    confirmedAt,
  );
});
