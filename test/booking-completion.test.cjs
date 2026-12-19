'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

process.env.GPC_DB_PATH = ':memory:';
const db = require('../db');

function createAccount(username) {
  return Number(db.insertUser({
    username,
    email: `${username}@example.test`,
    password_hash: 'test-hash',
    role: 'client',
    spot: username,
    phone: '',
  }));
}

test('accepted bookings can be completed once and stop blocking account deletion', () => {
  const clientId = createAccount('booking-client');
  const photographerId = createAccount('booking-creator');
  const otherPhotographerId = createAccount('other-booking-creator');
  const bookingId = Number(db.insertBooking({
    client_id: clientId,
    photographer_id: photographerId,
    event_date: '2999-12-31',
    event_time: '12:00',
    details: 'Campus portrait session',
    amount_minor: 0,
    platform_fee_minor: 0,
    creator_net_minor: 0,
    payment_status: 'pending',
    payment_reference: '',
  }));

  assert.equal(db.updateBookingStatus(bookingId, photographerId, 'accepted'), 1);
  assert.equal(db.hasFutureAcceptedBooking(clientId), true);
  assert.equal(db.completeBooking(bookingId, otherPhotographerId, 1234), 0);
  assert.equal(db.completeBooking(bookingId, photographerId, 1234), 1);
  assert.equal(db.findBookingById(bookingId).completed_at, 1234);
  assert.equal(db.hasFutureAcceptedBooking(clientId), false);
  assert.equal(db.completeBooking(bookingId, photographerId, 5678), 0);
});
