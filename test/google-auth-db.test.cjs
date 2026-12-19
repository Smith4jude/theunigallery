'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

process.env.GPC_DB_PATH = ':memory:';
const store = require('../db');

function insertPasswordAccount(username, email) {
  return Number(store.insertUser({
    username,
    email,
    password_hash: 'test-password-hash',
    role: 'client',
    spot: username,
    phone: '',
  }));
}

test('Google auth state is single-use and bound to its initiating browser', () => {
  const now = Date.now();
  store.createGoogleAuthState({
    state_hash: 'state-hash',
    browser_hash: 'browser-hash',
    purpose: 'login',
    user_id: null,
    expires_at: now + 60_000,
    created_at: now,
  });
  assert.equal(store.consumeGoogleAuthState('state-hash', 'other-browser-hash', now), null);
  assert.equal(store.consumeGoogleAuthState('state-hash', 'browser-hash', now).purpose, 'login');
  assert.equal(store.consumeGoogleAuthState('state-hash', 'browser-hash', now), null);
});

test('Google deletion authorization state requires an account and is single-use', () => {
  const userId = insertPasswordAccount('google-delete-user', 'delete-google@example.test');
  const now = Date.now();
  assert.throws(() => store.createGoogleAuthState({
    state_hash: 'delete-without-user',
    browser_hash: 'delete-browser',
    purpose: 'delete',
    user_id: null,
    expires_at: now + 60_000,
    created_at: now,
  }), /CHECK constraint failed/);
  store.createGoogleAuthState({
    state_hash: 'delete-state-hash',
    browser_hash: 'delete-browser-hash',
    purpose: 'delete',
    user_id: userId,
    expires_at: now + 60_000,
    created_at: now,
  });
  const consumed = store.consumeGoogleAuthState(
    'delete-state-hash',
    'delete-browser-hash',
    now,
  );
  assert.equal(consumed.purpose, 'delete');
  assert.equal(consumed.user_id, userId);
  assert.equal(
    store.consumeGoogleAuthState('delete-state-hash', 'delete-browser-hash', now),
    null,
  );
});

test('Google onboarding records accepted age and policy', () => {
  const now = Date.now();
  store.createGoogleOnboardingToken({
    token_hash: 'onboarding-token-hash',
    google_subject: 'new-google-subject',
    email: 'google-new@example.test',
    expires_at: now + 60_000,
    created_at: now,
  });
  const completed = store.completeGoogleOnboarding('onboarding-token-hash', {
    username: 'google-new-user',
    spot: 'Google New User',
    password_hash: 'unusable-random-password-hash',
    privacy_policy_version: 'test-v1',
  }, now);

  assert.deepEqual(completed, { status: 'created', userId: completed.userId });
  const account = store.findByLoginIdentifier('google-new-user');
  assert.equal(account.google_subject, 'new-google-subject');
  assert.equal(account.password_auth_enabled, 0);
  assert.equal(account.age_confirmed_at, now);
  const policy = store.db.prepare(`
    SELECT privacy_policy_accepted_at, privacy_policy_version, spot
    FROM users WHERE id = ?
  `).get(completed.userId);
  assert.deepEqual(policy, {
    privacy_policy_accepted_at: now,
    privacy_policy_version: 'test-v1',
    spot: 'Google New User',
  });
});

test('privacy acceptance upgrades existing accounts and removes other sessions safely', () => {
  const userId = insertPasswordAccount('policy-upgrade-user', 'policy-upgrade@example.test');
  store.insertSession({
    id: 'policy-current-session',
    user_id: userId,
    expires_at: Date.now() + 60_000,
  });
  store.insertSession({
    id: 'policy-other-session',
    user_id: userId,
    expires_at: Date.now() + 60_000,
  });

  const acceptedAt = Date.now();
  assert.equal(store.acceptPrivacyPolicy(userId, 'test-current-v2', acceptedAt), 1);
  assert.deepEqual(
    store.deleteOtherSessionsForUser(userId, 'policy-current-session'),
    ['policy-other-session'],
  );
  assert.ok(store.findSession('policy-current-session'));
  assert.equal(store.findSession('policy-other-session'), null);
  const policy = store.db.prepare(`
    SELECT privacy_policy_accepted_at, privacy_policy_version
    FROM users WHERE id = ?
  `).get(userId);
  assert.deepEqual(policy, {
    privacy_policy_accepted_at: acceptedAt,
    privacy_policy_version: 'test-current-v2',
  });
});

test('Google linking requires exact account email and cannot unlink without password auth', () => {
  const userId = insertPasswordAccount('google-link-user', 'link@example.test');
  assert.deepEqual(
    store.linkGoogleAccount(userId, 'linked-subject', 'other@example.test'),
    { status: 'email_mismatch' },
  );
  assert.deepEqual(
    store.linkGoogleAccount(userId, 'linked-subject', 'link@example.test'),
    { status: 'linked' },
  );
  assert.deepEqual(store.getAuthMethods(userId), {
    passwordLoginEnabled: true,
    googleLinked: true,
  });
  assert.deepEqual(store.unlinkGoogleAccount(userId), { status: 'unlinked' });

  store.createGoogleOnboardingToken({
    token_hash: 'google-only-token-hash',
    google_subject: 'google-only-subject',
    email: 'google-only@example.test',
    expires_at: Date.now() + 60_000,
    created_at: Date.now(),
  });
  const googleOnly = store.completeGoogleOnboarding('google-only-token-hash', {
    username: 'google-only-user',
    spot: 'Google Only User',
    password_hash: 'random-unusable-password-hash',
    privacy_policy_version: 'test-v1',
  });
  assert.deepEqual(store.unlinkGoogleAccount(googleOnly.userId), {
    status: 'password_required',
  });
  assert.equal(store.findByGoogleSubject('google-only-subject').id, googleOnly.userId);
  store.upsertPasswordResetToken({
    user_id: googleOnly.userId,
    token_hash: 'google-only-password-reset',
    expires_at: Date.now() + 60_000,
    created_at: Date.now(),
  });
  assert.equal(
    store.consumePasswordReset(
      'google-only-password-reset',
      'new-password-hash',
      Date.now(),
    ),
    googleOnly.userId,
  );
  assert.deepEqual(store.getAuthMethods(googleOnly.userId), {
    passwordLoginEnabled: true,
    googleLinked: true,
  });
  assert.deepEqual(store.unlinkGoogleAccount(googleOnly.userId), {
    status: 'unlinked',
  });
});

test('Google onboarding cannot claim an existing password account by email', () => {
  insertPasswordAccount('existing-password-user', 'existing-google@example.test');
  store.createGoogleOnboardingToken({
    token_hash: 'existing-email-token-hash',
    google_subject: 'another-google-subject',
    email: 'existing-google@example.test',
    expires_at: Date.now() + 60_000,
    created_at: Date.now(),
  });

  assert.deepEqual(store.completeGoogleOnboarding('existing-email-token-hash', {
    username: 'google-collision-user',
    spot: 'Google Collision User',
    password_hash: 'random-unusable-password-hash',
    privacy_policy_version: 'test-v1',
  }), { status: 'account_exists' });
  assert.equal(store.findByGoogleSubject('another-google-subject'), null);
});

test('googleLinked status after sign-in methods', () => {
  // After Google sign-in, googleLinked should be true
  const googleUserId = Number(store.insertUser({
    username: 'google-user',
    email: 'google@example.test',
    password_hash: 'test-password-hash',
    role: 'client',
    spot: 'Google User',
    phone: '',
  }));
  store.linkGoogleAccount(googleUserId, 'google-subject-123', 'google@example.test');
  const googleAuthMethods = store.getAuthMethods(googleUserId);
  assert.deepEqual(googleAuthMethods.googleLinked, true);

  // After email/password sign-in, googleLinked should be false
  const passwordUserId = insertPasswordAccount('password-user', 'password@example.test');
  const passwordAuthMethods = store.getAuthMethods(passwordUserId);
  assert.deepEqual(passwordAuthMethods.googleLinked, false);
});
