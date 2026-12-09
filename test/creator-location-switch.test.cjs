'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  resetCreatorLocationForPersonalSwitch,
} = require('../creator-location-switch');

test('switching to Personal clears availability, positions, socket locations, and radar tokens', () => {
  const userId = 42;
  const sessionId = 'switch-session';
  const activeSocket = {
    data: {
      userId,
      sessionId,
      location: { lat: 1, lng: 2 },
      radarRadius: 50,
      radarSearchId: 'active-search',
    },
  };
  const otherSessionSocket = {
    data: {
      userId,
      sessionId: 'other-session',
      location: { lat: 3, lng: 4 },
      radarRadius: 100,
      radarSearchId: 'other-search',
    },
  };
  const devices = [{
    userId,
    available: true,
    online: true,
    lat: 1,
    lng: 2,
    accuracy: 5,
  }];
  const availablePositions = new Map([
    [userId, { lat: 1, lng: 2, updatedAt: Date.now() }],
  ]);
  const socketsByUserId = new Map([
    [userId, new Set(['active-socket', 'other-socket'])],
  ]);
  const io = {
    sockets: {
      sockets: new Map([
        ['active-socket', activeSocket],
        ['other-socket', otherSessionSocket],
      ]),
    },
  };
  const radarSearches = new Map([
    ['active-search', { userId, searchId: 'active-search' }],
    ['other-search', { userId, searchId: 'other-search' }],
    ['unrelated-search', { userId: 99, searchId: 'unrelated-search' }],
  ]);
  const radarContinuationRequestTimes = new Map([
    [userId, [Date.now()]],
    [99, [Date.now()]],
  ]);
  const disconnectedSessions = [];
  let broadcasts = 0;

  resetCreatorLocationForPersonalSwitch({
    userId,
    sessionId,
    devices,
    availablePositions,
    socketsByUserId,
    io,
    radarSearches,
    radarContinuationRequestTimes,
    disconnectSessionSockets: (value) => disconnectedSessions.push(value),
    broadcastRadarUpdates: () => { broadcasts += 1; },
  });

  assert.deepEqual(devices[0], {
    userId,
    available: false,
    online: false,
    lat: null,
    lng: null,
    accuracy: null,
  });
  assert.equal(availablePositions.has(userId), false);
  assert.equal(activeSocket.data.location, null);
  assert.equal(otherSessionSocket.data.location, null);
  assert.equal(activeSocket.data.radarRadius, null);
  assert.equal(otherSessionSocket.data.radarSearchId, null);
  assert.equal(radarSearches.has('active-search'), false);
  assert.equal(radarSearches.has('other-search'), false);
  assert.equal(radarSearches.has('unrelated-search'), true);
  assert.equal(radarContinuationRequestTimes.has(userId), false);
  assert.deepEqual(disconnectedSessions, [sessionId]);
  assert.equal(broadcasts, 1);
});
