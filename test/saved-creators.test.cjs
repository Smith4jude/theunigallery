'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

process.env.GPC_DB_PATH = ':memory:';
const db = require('../db');
const raw = db.db;

function createAccount(username) {
  const accountId = Number(db.insertUser({
    username,
    email: `${username}@example.test`,
    password_hash: 'test-hash',
    role: 'client',
    spot: username,
    phone: '',
  }));
  raw.prepare('UPDATE users SET email_verified = 1, age_confirmed_at = ? WHERE id = ?')
    .run(Date.now(), accountId);
  return {
    accountId,
    username,
    identity: db.findPersonalIdentityByAccountId(accountId),
  };
}

function createCreator(label) {
  const account = createAccount(label);
  db.saveCreatorProfile({
    user_id: account.accountId,
    business_name: `Creator ${label}`,
    business_name_key: `creator ${label}`,
    profile_photo: '',
    category: 'Portrait',
    bio: '',
    hourly_rate: 10000,
    accept_bookings: 1,
    gear: '[]',
  });
  const profile = db.findCreatorProfileByUserId(account.accountId);
  return { ...account, creatorIdentityId: profile.identity_id };
}

function befriend(first, second) {
  const [low, high] = [first.accountId, second.accountId].sort((a, b) => a - b);
  raw.prepare(`
    INSERT OR IGNORE INTO friendships
      (user_low_id, user_high_id, requester_id, status, created_at, updated_at)
    VALUES (?, ?, ?, 'accepted', ?, ?)
  `).run(low, high, first.accountId, Date.now(), Date.now());
}

test('saving a creator is idempotent and unsaving removes it', () => {
  const student = createAccount('saver-one');
  const creator = createCreator('onesave');

  assert.equal(db.saveCreator(student.accountId, creator.creatorIdentityId), 1);
  assert.equal(db.saveCreator(student.accountId, creator.creatorIdentityId), 0);
  assert.equal(db.isCreatorSaved(student.accountId, creator.creatorIdentityId), true);
  assert.deepEqual(db.listSavedCreatorIds(student.accountId), [creator.creatorIdentityId]);
  assert.equal(db.listSavedCreators(student.accountId)[0].business_name, 'Creator onesave');

  assert.equal(db.unsaveCreator(student.accountId, creator.creatorIdentityId), 1);
  assert.equal(db.isCreatorSaved(student.accountId, creator.creatorIdentityId), false);
  assert.deepEqual(db.listSavedCreators(student.accountId), []);
});

test('fellow creators surface mutual-saved and popular creators, excluding saved and blocked', () => {
  const viewer = createAccount('fc-viewer');
  const friendOne = createAccount('fc-friend-one');
  const friendTwo = createAccount('fc-friend-two');
  befriend(viewer, friendOne);
  befriend(viewer, friendTwo);

  const mutualCreator = createCreator('fc-mutual');
  db.saveCreator(friendOne.accountId, mutualCreator.creatorIdentityId);
  db.saveCreator(friendTwo.accountId, mutualCreator.creatorIdentityId);

  const popularCreator = createCreator('fc-popular');
  for (const label of ['fc-stranger-a', 'fc-stranger-b', 'fc-stranger-c']) {
    db.saveCreator(createAccount(label).accountId, popularCreator.creatorIdentityId);
  }

  const blockedCreator = createCreator('fc-blocked');
  db.saveCreator(friendOne.accountId, blockedCreator.creatorIdentityId);
  db.addUserBlock(viewer.accountId, blockedCreator.accountId);

  const fellow = db.listFellowCreators(viewer.accountId);
  const byId = new Map(fellow.map((entry) => [entry.creatorIdentityId, entry]));

  assert.equal(byId.get(mutualCreator.creatorIdentityId)?.mutualSavers, 2);
  assert.equal(byId.get(popularCreator.creatorIdentityId)?.saversCount, 3);
  assert.equal(byId.has(blockedCreator.creatorIdentityId), false);

  db.saveCreator(viewer.accountId, mutualCreator.creatorIdentityId);
  const afterSave = db.listFellowCreators(viewer.accountId);
  assert.equal(
    afterSave.some((entry) => entry.creatorIdentityId === mutualCreator.creatorIdentityId),
    false,
  );
});
