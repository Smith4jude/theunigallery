'use strict';

process.env.GPC_DB_PATH = ':memory:';

const assert = require('node:assert/strict');
const test = require('node:test');
const db = require('../db');

const now = 1_800_000_000_000;

function insertUser(username) {
  return Number(db.db.prepare(`
    INSERT INTO users (username, password_hash) VALUES (?, 'test-hash')
  `).run(username).lastInsertRowid);
}

test('timer purges delete expired reset tokens, verification codes and declined requests', () => {
  const expiredResetUser = insertUser('expired-reset-user');
  const freshResetUser = insertUser('fresh-reset-user');
  db.db.prepare(`
    INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at)
    VALUES (?, 'expired-hash', ?, ?), (?, 'fresh-hash', ?, ?)
  `).run(expiredResetUser, now - 1, now - 1000, freshResetUser, now + 100000, now - 1000);

  const expiredCodeUser = insertUser('expired-code-user');
  const freshCodeUser = insertUser('fresh-code-user');
  db.db.prepare(`
    INSERT INTO email_verification_codes (user_id, code_hash, salt, expires_at, attempts, last_sent_at)
    VALUES (?, 'hash', 'salt', ?, 0, ?), (?, 'hash', 'salt', ?, 0, ?)
  `).run(expiredCodeUser, now - 1, now - 1000, freshCodeUser, now + 100000, now - 1000);

  const lowUser = Math.min(expiredResetUser, freshResetUser);
  const highUser = Math.max(expiredResetUser, freshResetUser);
  const declineNow = now;
  db.db.prepare(`
    INSERT INTO declined_friend_requests (user_low_id, user_high_id, declined_at)
    VALUES (?, ?, ?)
  `).run(lowUser, highUser, declineNow - 8 * 24 * 60 * 60 * 1000);
  const otherLow = Math.min(expiredCodeUser, freshCodeUser);
  const otherHigh = Math.max(expiredCodeUser, freshCodeUser);
  db.db.prepare(`
    INSERT INTO declined_friend_requests (user_low_id, user_high_id, declined_at)
    VALUES (?, ?, ?)
  `).run(otherLow, otherHigh, declineNow - 1 * 24 * 60 * 60 * 1000);

  assert.equal(db.deleteExpiredPasswordResetTokens(now), 1);
  assert.equal(db.deleteExpiredEmailVerificationCodes(now), 1);
  assert.equal(db.pruneDeclinedFriendRequests(now), 1);

  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM password_reset_tokens').get().c, 1);
  assert.equal(db.db.prepare('SELECT user_id FROM password_reset_tokens').get().user_id, freshResetUser);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM email_verification_codes').get().c, 1);
  assert.equal(db.db.prepare('SELECT user_id FROM email_verification_codes').get().user_id, freshCodeUser);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM declined_friend_requests').get().c, 1);
  assert.equal(
    db.db.prepare('SELECT declined_at FROM declined_friend_requests').get().declined_at,
    declineNow - 1 * 24 * 60 * 60 * 1000,
  );
});
