'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

process.env.GPC_DB_PATH = ':memory:';
const db = require('../db');

function createAccount(username) {
  const accountId = Number(db.insertUser({
    username,
    email: `${username}@example.test`,
    password_hash: 'test-hash',
    role: 'client',
    spot: username,
    phone: '',
  }));
  return {
    accountId,
    identity: db.findPersonalIdentityByAccountId(accountId),
  };
}

test('post interactions persist and disappear across a block relationship', () => {
  const owner = createAccount('interaction-owner');
  const viewer = createAccount('interaction-viewer');
  const commenter = createAccount('interaction-commenter');
  const postId = Number(db.insertPost({
    owner_id: owner.accountId,
    identity_id: owner.identity.id,
    identity_type: owner.identity.identity_type,
    photo_filename: 'test-photo.jpg',
    caption: 'A test post',
  }));

  db.setPostLike(
    postId,
    commenter.identity.id,
    commenter.identity.identity_type,
    true,
  );
  assert.equal(
    db.getPostInteractionSummary(postId, viewer.accountId, viewer.identity.id).like_count,
    1,
  );

  const commentId = db.insertPostComment({
    post_id: postId,
    identity_id: commenter.identity.id,
    identity_type: commenter.identity.identity_type,
    body: 'A test comment',
  });
  assert.equal(db.listPostComments(postId, viewer.accountId).length, 1);
  assert.equal(db.findPostComment(commentId).body, 'A test comment');

  const suspensionId = Number(db.insertAccountSuspension({
    user_id: commenter.accountId,
    suspended_by: owner.accountId,
    reason: 'test',
    suspended_at: Date.now(),
    ends_at: null,
  }));
  let summary = db.getPostInteractionSummary(
    postId,
    viewer.accountId,
    viewer.identity.id,
  );
  assert.equal(summary.like_count, 0);
  assert.equal(summary.comment_count, 0);
  assert.deepEqual(db.listPostComments(postId, viewer.accountId), []);
  assert.equal(db.updateAccountSuspensionStatus({
    id: suspensionId,
    status: 'expired',
    unsuspended_by: owner.accountId,
    unsuspended_at: Date.now(),
  }), 1);

  summary = db.getPostInteractionSummary(
    postId,
    viewer.accountId,
    viewer.identity.id,
  );
  assert.equal(summary.like_count, 1);
  assert.equal(summary.comment_count, 1);

  db.addUserBlock(viewer.accountId, commenter.accountId);
  summary = db.getPostInteractionSummary(
    postId,
    viewer.accountId,
    viewer.identity.id,
  );
  assert.equal(summary.like_count, 0);
  assert.equal(summary.comment_count, 0);
  assert.deepEqual(db.listPostComments(postId, viewer.accountId), []);

  assert.equal(db.deletePostCommentForAccount(commentId, viewer.accountId), 0);
  assert.equal(db.deletePostCommentForAccount(commentId, commenter.accountId), 1);
});
