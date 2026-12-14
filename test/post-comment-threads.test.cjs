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

function insertComment(postId, account, body, parentId) {
  return Number(db.insertPostComment({
    post_id: postId,
    identity_id: account.identity.id,
    identity_type: account.identity.identity_type,
    body,
    parent_comment_id: parentId ?? null,
  }));
}

let postCounter = 0;

function createPostWithComments(label) {
  const owner = createAccount(`${label}-owner`);
  const commenter = createAccount(`${label}-commenter`);
  const viewer = createAccount(`${label}-viewer`);
  if (!owner.identity || !commenter.identity || !viewer.identity) {
    throw new Error('test accounts are missing personal identities');
  }
  const postId = Number(db.insertPost({
    owner_id: owner.accountId,
    identity_id: owner.identity.id,
    identity_type: owner.identity.identity_type,
    photo_filename: `test-photo-${postCounter++}.jpg`,
    caption: 'A test post',
  }));
  return { owner, commenter, viewer, postId };
}

test('a reply is stored with its parent and is not a top-level comment', () => {
  const { commenter, viewer, postId } = createPostWithComments('threads-a');
  const parentId = insertComment(postId, commenter, 'Top comment');
  const replyId = insertComment(postId, commenter, 'Reply comment', parentId);

  const parent = db.findPostComment(parentId);
  assert.equal(parent.parent_comment_id, null);

  const reply = db.findPostComment(replyId);
  assert.equal(reply.parent_comment_id, parentId);

  const rows = db.listPostComments(postId, viewer.accountId);
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((row) => row.parent_comment_id === null).length, 1);
  assert.equal(rows.filter((row) => row.id === replyId).length, 1);
});

test('liking a comment increments the count and sets liked', () => {
  const { commenter, viewer, postId } = createPostWithComments('threads-b');
  const commentId = insertComment(postId, commenter, 'A comment');

  assert.equal(db.countPostCommentLikes(commentId), 0);
  assert.equal(db.setPostCommentLike(commentId, viewer.accountId, true), 1);
  assert.equal(db.countPostCommentLikes(commentId), 1);

  const row = db.listPostComments(postId, viewer.accountId)
    .find((entry) => entry.id === commentId);
  assert.equal(row.like_count, 1);
  assert.equal(row.viewer_liked, 1);

  assert.equal(db.setPostCommentLike(commentId, viewer.accountId, false), 1);
  assert.equal(db.countPostCommentLikes(commentId), 0);

  const updated = db.listPostComments(postId, viewer.accountId)
    .find((entry) => entry.id === commentId);
  assert.equal(updated.like_count, 0);
  assert.equal(updated.viewer_liked, 0);
});

test('only one comment can be pinned, and unpins when switched', () => {
  const { commenter, viewer, postId } = createPostWithComments('threads-c');
  const firstId = insertComment(postId, commenter, 'First');
  const secondId = insertComment(postId, commenter, 'Second');

  assert.equal(db.pinPostComment(postId, firstId, true), 1);
  assert.ok(db.findPostComment(firstId).pinned_at !== null);
  assert.equal(db.findPostComment(secondId).pinned_at, null);

  assert.equal(db.pinPostComment(postId, secondId, true), 1);
  assert.equal(db.findPostComment(firstId).pinned_at, null);
  assert.ok(db.findPostComment(secondId).pinned_at !== null);

  assert.equal(db.pinPostComment(postId, secondId, false), 1);
  assert.equal(db.findPostComment(secondId).pinned_at, null);

  const rows = db.listPostComments(postId, viewer.accountId);
  assert.equal(rows.filter((row) => row.pinned_at !== null).length, 0);
});

test('deleting a parent comment also deletes its replies', () => {
  const { commenter, viewer, postId } = createPostWithComments('threads-d');
  const parentId = insertComment(postId, commenter, 'Parent');
  const replyId = insertComment(postId, commenter, 'Reply', parentId);
  const standaloneId = insertComment(postId, commenter, 'Standalone');

  assert.equal(db.deletePostCommentThread(parentId), 1);

  assert.equal(db.findPostComment(parentId), null);
  assert.equal(db.findPostComment(replyId), null);
  assert.ok(db.findPostComment(standaloneId));

  const rows = db.listPostComments(postId, viewer.accountId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, standaloneId);
});

test('deleting a non-parent comment removes only that comment', () => {
  const { commenter, viewer, postId } = createPostWithComments('threads-e');
  const parentId = insertComment(postId, commenter, 'Parent');
  const replyId = insertComment(postId, commenter, 'Reply', parentId);
  const standaloneId = insertComment(postId, commenter, 'Standalone');

  assert.equal(db.deletePostComment(standaloneId), 1);

  assert.equal(db.findPostComment(standaloneId), null);
  assert.ok(db.findPostComment(parentId));
  assert.ok(db.findPostComment(replyId));
});
