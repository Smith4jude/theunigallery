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

test('events support per-account RSVPs and polls expose aggregate votes only', () => {
  const owner = createAccount('community-owner');
  const attendee = createAccount('community-attendee');
  const now = Date.now();
  const eventId = db.insertCampusEvent({
    owner_id: owner.accountId,
    identity_id: owner.identity.id,
    identity_type: owner.identity.identity_type,
    title: 'Campus photo walk',
    details: 'Meet near the library.',
    starts_at: now + 60 * 60 * 1000,
    venue: 'Main library',
    created_at: now,
  });

  assert.equal(db.listCampusEvents(attendee.accountId)[0].going_count, 0);
  db.setCampusEventRsvp(eventId, attendee.accountId, true, now);
  const event = db.listCampusEvents(attendee.accountId)[0];
  assert.equal(event.viewer_going, 1);
  assert.equal(event.going_count, 1);
  db.setCampusEventRsvp(eventId, attendee.accountId, false, now);
  assert.equal(db.listCampusEvents(attendee.accountId)[0].going_count, 0);

  const pollId = db.createFeedPoll({
    owner_id: owner.accountId,
    identity_id: owner.identity.id,
    identity_type: owner.identity.identity_type,
    question: 'Which campus location should we photograph?',
    closes_at: now + 60 * 60 * 1000,
    created_at: now,
  }, ['Library', 'Garden']);
  const [library, garden] = db.listFeedPolls(attendee.accountId)[0].options;

  db.voteFeedPoll(pollId, library.id, attendee.accountId, now);
  let poll = db.listFeedPolls(attendee.accountId)[0];
  assert.equal(poll.viewer_vote, library.id);
  assert.deepEqual(poll.options.map((option) => option.vote_count), [1, 0]);

  db.voteFeedPoll(pollId, garden.id, attendee.accountId, now + 1);
  poll = db.listFeedPolls(attendee.accountId)[0];
  assert.equal(poll.viewer_vote, garden.id);
  assert.deepEqual(poll.options.map((option) => option.vote_count), [0, 1]);
  assert.equal(Object.hasOwn(poll, 'account_id'), false);
  assert.equal(Object.hasOwn(poll.options[0], 'account_id'), false);
});
