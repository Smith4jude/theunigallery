'use strict';

const { OAuth2Client } = require('google-auth-library');

class GoogleAuthenticationError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'GoogleAuthenticationError';
  }
}

async function verifyGoogleAuthorizationCode({
  code,
  clientId,
  clientSecret,
  createClient = (id, secret) => new OAuth2Client(id, secret, 'postmessage'),
}) {
  if (typeof clientId !== 'string' || !clientId.trim() ||
      typeof clientSecret !== 'string' || !clientSecret.trim()) {
    throw new GoogleAuthenticationError('Google sign-in is not configured.');
  }
  if (typeof code !== 'string' || !code.trim()) {
    throw new GoogleAuthenticationError('Google did not return an authorization code.');
  }

  // Test-only seam, mirroring the mock email provider. It never activates
  // outside NODE_ENV=test, and production always verifies real Google tokens.
  if (process.env.NODE_ENV === 'test' &&
      process.env.GOOGLE_AUTH_TEST_SUBJECT &&
      process.env.GOOGLE_AUTH_TEST_EMAIL) {
    if (code !== (process.env.GOOGLE_AUTH_TEST_CODE || 'test-google-code')) {
      throw new GoogleAuthenticationError('Google sign-in could not be verified.');
    }
    return {
      subject: process.env.GOOGLE_AUTH_TEST_SUBJECT,
      email: process.env.GOOGLE_AUTH_TEST_EMAIL.trim().toLowerCase(),
    };
  }

  try {
    const client = createClient(clientId, clientSecret);
    const { tokens } = await client.getToken(code);
    if (typeof tokens?.id_token !== 'string' || !tokens.id_token) {
      throw new GoogleAuthenticationError('Google did not return a verified identity token.');
    }

    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: clientId,
    });
    const payload = ticket.getPayload();
    if (!payload || payload.email_verified !== true ||
        typeof payload.sub !== 'string' || !payload.sub ||
        typeof payload.email !== 'string' || !payload.email.trim()) {
      throw new GoogleAuthenticationError('Google account email must be verified.');
    }

    return {
      subject: payload.sub,
      email: payload.email.trim().toLowerCase(),
    };
  } catch (error) {
    if (error instanceof GoogleAuthenticationError) throw error;
    throw new GoogleAuthenticationError('Google sign-in could not be verified.', {
      cause: error,
    });
  }
}

function classifyGoogleAccount(db, identity) {
  const linkedAccount = db.findByGoogleSubject(identity.subject);
  if (linkedAccount) return { type: 'linked', account: linkedAccount };

  const accountWithEmail = db.findAccountByEmail(identity.email);
  if (!accountWithEmail) return { type: 'new' };
  if (accountWithEmail.google_subject &&
      accountWithEmail.google_subject !== identity.subject) {
    return { type: 'different_google_account', account: accountWithEmail };
  }
  return { type: 'password_account', account: accountWithEmail };
}

module.exports = {
  GoogleAuthenticationError,
  classifyGoogleAccount,
  verifyGoogleAuthorizationCode,
};
