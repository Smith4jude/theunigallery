'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  classifyGoogleAccount,
  GoogleAuthenticationError,
  verifyGoogleAuthorizationCode,
} = require('../google-auth');

function createClient(payload) {
  return {
    async getToken(code) {
      assert.equal(code, 'one-time-code');
      return { tokens: { id_token: 'signed-id-token' } };
    },
    async verifyIdToken(options) {
      assert.equal(options.idToken, 'signed-id-token');
      assert.equal(options.audience, 'web-client-id');
      return { getPayload: () => payload };
    },
  };
}

test('Google code exchange accepts only a verified email from the verified token', async () => {
  const identity = await verifyGoogleAuthorizationCode({
    code: 'one-time-code',
    clientId: 'web-client-id',
    clientSecret: 'server-only-secret',
    createClient: () => createClient({
      sub: 'google-subject',
      email: 'User@Example.test',
      email_verified: true,
      name: 'Ignored Google profile name',
    }),
  });

  assert.deepEqual(identity, {
    subject: 'google-subject',
    email: 'user@example.test',
  });
});

test('Google code exchange rejects unverified email claims', async () => {
  await assert.rejects(
    verifyGoogleAuthorizationCode({
      code: 'one-time-code',
      clientId: 'web-client-id',
      clientSecret: 'server-only-secret',
      createClient: () => createClient({
        sub: 'google-subject',
        email: 'user@example.test',
        email_verified: false,
      }),
    }),
    GoogleAuthenticationError,
  );
});

test('Google account classification never merges a password account by matching email', () => {
  const passwordAccount = {
    id: 8,
    email: 'user@example.test',
    password_auth_enabled: 1,
    google_subject: null,
  };
  const db = {
    findByGoogleSubject: () => null,
    findAccountByEmail: () => passwordAccount,
  };

  assert.deepEqual(classifyGoogleAccount(db, {
    subject: 'google-subject',
    email: 'user@example.test',
  }), {
    type: 'password_account',
    account: passwordAccount,
  });
});

test('Google email changes do not overwrite the account email stored by subject', () => {
  const account = {
    id: 12,
    email: 'original@example.test',
    password_auth_enabled: 0,
    google_subject: 'stable-google-subject',
  };
  const db = {
    findByGoogleSubject: (subject) =>
      subject === 'stable-google-subject' ? account : null,
    findAccountByEmail: () => {
      throw new Error('Email lookup must not override subject identity.');
    },
  };

  const resolution = classifyGoogleAccount(db, {
    subject: 'stable-google-subject',
    email: 'changed@example.test',
  });

  assert.equal(resolution.type, 'linked');
  assert.equal(resolution.account.email, 'original@example.test');
});
