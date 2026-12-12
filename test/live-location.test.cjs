'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { clearSessionCookie, setSessionCookie } = require('../auth');
const {
  LOCATION_TTL_MS,
  MAX_LOCATION_ACCURACY_METERS,
  MAX_LOCATION_SPEED_MPS,
  MAX_RADAR_CONTINUATIONS_PER_HOUR,
  MAX_RADAR_SEARCHES_PER_HOUR,
  RADAR_CONTINUATION_WINDOW_MS,
  RADAR_SEARCH_WINDOW_MS,
  allowRadarContinuation,
  allowRadarSearch,
  allowPositionUpdate,
  canSetAvailability,
  clearCreatorAvailability,
  createSocketAuthMiddleware,
  getNearbyCreators,
  getNearbyStudents,
  hasImpossibleLocationJump,
  parseSocketPosition,
  parseReportedAccuracy,
  pruneStalePositions,
  startRadarSearch,
} = require('../live-location');

const now = 1_800_000_000_000;

test('session cookies are HttpOnly and SameSite=Lax, Secure only in production', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const headers = {};
  const response = { setHeader: (name, value) => { headers[name] = value; } };
  try {
    process.env.NODE_ENV = 'development';
    setSessionCookie(response, 'session', 60_000, false);
    assert.match(headers['Set-Cookie'], /HttpOnly/);
    assert.match(headers['Set-Cookie'], /SameSite=Lax/);
    assert.doesNotMatch(headers['Set-Cookie'], /Secure/);

    process.env.NODE_ENV = 'production';
    setSessionCookie(response, 'session', 60_000, false);
    assert.match(headers['Set-Cookie'], /HttpOnly/);
    assert.match(headers['Set-Cookie'], /SameSite=Lax/);
    assert.match(headers['Set-Cookie'], /Secure/);
    clearSessionCookie(response);
    assert.match(headers['Set-Cookie'], /HttpOnly/);
    assert.match(headers['Set-Cookie'], /SameSite=Lax/);
    assert.match(headers['Set-Cookie'], /Secure/);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

function makeDevice(userId, role, available) {
  return {
    userId,
    username: `user${userId}`,
    role,
    spot: '',
    creatorProfileId: role === 'photographer' ? userId + 1000 : null,
    businessName: role === 'photographer' ? `Studio ${userId}` : '',
    category: role === 'photographer' ? 'Portrait' : '',
    available,
    availableUntil: available ? now + 60 * 60 * 1000 : null,
    online: available,
  };
}

test('nearby results include only available creators and omit exact coordinates', () => {
  const positions = new Map([
    [2, { lat: 0, lng: 0.0001, updatedAt: now }],
    [3, { lat: 0, lng: 0.0002, updatedAt: now }],
    [4, { lat: 0, lng: 0.0003, updatedAt: now }],
    [5, { lat: 0, lng: 0.0006, updatedAt: now }],
    [6, { lat: 0, lng: 0.0013, updatedAt: now }],
  ]);
  const creators = getNearbyCreators({
    requesterId: 1,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [
      makeDevice(2, 'photographer', true),
      makeDevice(3, 'photographer', false),
      makeDevice(4, 'client', true),
      makeDevice(5, 'photographer', true),
      makeDevice(6, 'photographer', true),
    ],
    sessionId: 'session-one',
    isBlockedBetween: () => false,
    now,
  });

  // Ordered by the stable per-session hash of the creator ID, not by distance:
  // HMAC('session-one', id) sorts 1005 < 1002 < 1006.
  assert.deepEqual(creators.map((creator) => creator.id), [1005, 1002, 1006]);
  assert.deepEqual(
    Object.keys(creators[0]).sort(),
    [
      'acceptBookings', 'angle', 'businessName', 'category', 'distance',
      'availableUntil', 'hourlyRate', 'id', 'photoUrl', 'username',
    ].sort(),
  );
  const closest = creators.find((creator) => creator.id === 1002);
  assert.equal(closest.acceptBookings, false);
  assert.equal(closest.hourlyRate, null);
  assert.doesNotMatch(
    JSON.stringify(creators),
    /latitude|longitude|"lat"|"lng"|exactDistance|updatedAt/i,
  );
  assert.equal(closest.businessName, 'Studio 2');
  assert.equal(closest.category, 'Portrait');
  assert.equal(closest.photoUrl, '/photographer/1002/photo');
  assert.equal(closest.availableUntil, now + 60 * 60 * 1000);
  assert.equal(closest.username, 'user2');
  assert.deepEqual(
    creators.map((creator) => creator.distance).sort((a, b) => a - b),
    [50, 100, 200],
  );
  assert.doesNotMatch(JSON.stringify(creators), /email|userId/i);

  const sameSession = getNearbyCreators({
    requesterId: 1,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [makeDevice(2, 'photographer', true)],
    sessionId: 'session-one',
    isBlockedBetween: () => false,
    now,
  });
  const anotherSession = getNearbyCreators({
    requesterId: 1,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [makeDevice(2, 'photographer', true)],
    sessionId: 'session-two',
    isBlockedBetween: () => false,
    now,
  });
  assert.equal(sameSession[0].angle, closest.angle);
  assert.notEqual(anotherSession[0].angle, closest.angle);
});

test('only accepted friends see verified Students sharing in Friends mode', () => {
  const positions = new Map([
    [2, { lat: 0, lng: 0.0001, updatedAt: now }],
    [3, { lat: 0, lng: 0.0002, updatedAt: now }],
    [4, { lat: 0, lng: 0.0003, updatedAt: now }],
    [5, { lat: 0, lng: 0.0004, updatedAt: now }],
    [7, { lat: 0, lng: 0.0005, updatedAt: now }],
  ]);
  const students = getNearbyStudents({
    requesterId: 1,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [
      {
        userId: 2,
        personalProfileId: 2002,
        personalSharingMode: 'friends',
        personalSharingExpiresAt: now + 60_000,
        emailVerified: true,
        username: 'student2',
        hasPersonalPhoto: false,
      },
      {
        userId: 3,
        personalProfileId: 2003,
        personalSharingMode: 'ghost',
        personalSharingExpiresAt: now + 60_000,
        emailVerified: true,
        username: 'student3',
      },
      {
        userId: 4,
        personalProfileId: 2004,
        personalSharingMode: 'friends',
        personalSharingExpiresAt: now + 60_000,
        emailVerified: false,
        username: 'student4',
      },
      {
        userId: 5,
        personalProfileId: 2005,
        personalSharingMode: 'friends',
        personalSharingExpiresAt: now + 60_000,
        emailVerified: true,
        username: 'student5',
      },
      {
        userId: 6,
        personalProfileId: 2006,
        personalSharingMode: 'friends',
        personalSharingExpiresAt: now - 1,
        emailVerified: true,
        username: 'student6',
      },
      {
        userId: 7,
        personalProfileId: 2007,
        personalSharingMode: 'friends',
        personalSharingExpiresAt: null,
        emailVerified: true,
        username: 'student7',
      },
    ],
    sessionId: 'session-one',
    isBlockedBetween: (requesterId, studentId) =>
      (requesterId === 1 && studentId === 5) ||
      (requesterId === 5 && studentId === 1),
    hasAcceptedFriendship: (requesterId, studentId) =>
      requesterId === 1 && [2, 7].includes(studentId),
    requesterIdentityType: 'personal',
    requesterIsSharing: true,
    now,
  });

  assert.deepEqual(students.map((student) => student.id), [2002]);
  assert.equal(Object.hasOwn(students[0], 'uid'), false);
  assert.equal(students[0].roleBadge, 'Student');
  assert.equal(students[0].displayName, 'student2');
  assert.equal(students[0].username, 'student2');
  assert.equal(students[0].type, 'personal');
  assert.equal(students[0].photoUrl, null);
  assert.equal(students[0].ringBand, 50);
  assert.doesNotMatch(
    JSON.stringify(students),
    /latitude|longitude|"lat"|"lng"|exactDistance|email|phone|location/i,
  );

  const strangerResults = getNearbyStudents({
    requesterId: 7,
    requesterIdentityType: 'personal',
    requesterIsSharing: true,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [{
      userId: 2,
      personalProfileId: 2002,
      personalSharingMode: 'friends',
      personalSharingExpiresAt: now + 60_000,
      emailVerified: true,
      username: 'student2',
    }],
    sessionId: 'session-stranger',
    isBlockedBetween: () => false,
    hasAcceptedFriendship: () => false,
    now,
  });
  assert.deepEqual(strangerResults, []);
  assert.deepEqual(getNearbyStudents({
    requesterId: 1,
    requesterIdentityType: 'creator',
    requesterIsSharing: true,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [{
      userId: 2,
      personalProfileId: 2002,
      personalSharingMode: 'friends',
      personalSharingExpiresAt: now + 60_000,
      emailVerified: true,
      username: 'student2',
    }],
    sessionId: 'session-creator',
    isBlockedBetween: () => false,
    hasAcceptedFriendship: () => true,
    now,
  }), []);
});

test('a hidden Student receives no friends; a sharing pair see each other', () => {
  const positions = new Map([
    [2, { lat: 0, lng: 0.0001, updatedAt: now }],
    [3, { lat: 0, lng: 0.0002, updatedAt: now }],
  ]);
  const makeDevice = (userId, expiresAt) => ({
    userId,
    personalProfileId: 2000 + userId,
    personalSharingMode: 'friends',
    personalSharingExpiresAt: expiresAt,
    emailVerified: true,
    username: `student${userId}`,
    hasPersonalPhoto: false,
  });
  const query = (requesterId, requesterIsSharing, devices) => getNearbyStudents({
    requesterId,
    requesterIdentityType: 'personal',
    requesterIsSharing,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices,
    sessionId: 'session-reciprocal',
    isBlockedBetween: () => false,
    hasAcceptedFriendship: () => true,
    now,
  });
  const bothSharing = [makeDevice(2, now + 60_000), makeDevice(3, now + 60_000)];
  // Hidden viewer gets nobody, even from a sharing friend.
  assert.deepEqual(query(2, false, bothSharing), []);
  // Sharing pair see each other both ways.
  assert.deepEqual(query(2, true, bothSharing).map((s) => s.id), [2003]);
  assert.deepEqual(query(3, true, bothSharing).map((s) => s.id), [2002]);
  // Friend whose sharing has expired is not shown.
  const friendExpired = [makeDevice(2, now + 60_000), makeDevice(3, now - 1)];
  assert.deepEqual(query(2, true, friendExpired), []);
  // An expired requester also cannot see a still-sharing friend.
  assert.deepEqual(query(3, false, friendExpired), []);
});

test('friend radar payloads expose only ring bands and no precise location fields', () => {
  const positions = new Map([
    [2, { lat: 0, lng: 0.0001, updatedAt: now }],
    [3, { lat: 0, lng: 0.0007, updatedAt: now }],
    [4, { lat: 0, lng: 0.0016, updatedAt: now }],
    [5, { lat: 0, lng: 0.00005, updatedAt: now }],
  ]);
  const students = getNearbyStudents({
    requesterId: 1,
    requesterIdentityType: 'personal',
    requesterIsSharing: true,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices: [...positions.keys()].map((userId) => ({
      userId,
      personalProfileId: 2000 + userId,
      personalSharingMode: 'friends',
      personalSharingExpiresAt: now + 60_000,
      emailVerified: true,
      username: `student${userId}`,
      hasPersonalPhoto: false,
    })),
    sessionId: 'session-bands',
    isBlockedBetween: () => false,
    hasAcceptedFriendship: () => true,
    now,
  });

  assert.equal(students.length, positions.size);
  assert.deepEqual(
    [...new Set(students.map((student) => student.ringBand))].sort((a, b) => a - b),
    [50, 100, 200],
  );
  for (const student of students) {
    assert.ok([50, 100, 200].includes(student.ringBand));
    assert.deepEqual(
      Object.keys(student).sort(),
      [
        'displayName', 'id', 'photoUrl', 'ringBand', 'roleBadge',
        'type', 'username',
      ].sort(),
    );
  }
  assert.doesNotMatch(
    JSON.stringify(students),
    /latitude|longitude|"lat"|"lng"|exactDistance|updatedAt|angle/i,
  );
});

test('expiring Creator availability removes its stored position and device coordinates', () => {
  const devices = [{
    userId: 7,
    available: true,
    availableUntil: now + 60 * 60 * 1000,
    online: true,
    lat: 1,
    lng: 2,
    accuracy: 5,
  }];
  const positions = new Map([
    [7, { lat: 1, lng: 2, updatedAt: now }],
  ]);

  assert.equal(clearCreatorAvailability(7, devices, positions), true);
  assert.equal(positions.has(7), false);
  assert.deepEqual(devices[0], {
    userId: 7,
    available: false,
    availableUntil: null,
    online: false,
    lat: null,
    lng: null,
    accuracy: null,
  });
});

test('radar omits accounts blocked in either direction', () => {
  const creators = getNearbyCreators({
    requesterId: 1,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 50,
    positions: new Map([[2, { lat: 0, lng: 0.0001, updatedAt: now }]]),
    devices: [makeDevice(2, 'photographer', true)],
    sessionId: 'session-one',
    isBlockedBetween: (requesterId, creatorId) =>
      (requesterId === 1 && creatorId === 2) ||
      (requesterId === 2 && creatorId === 1),
    now,
  });
  assert.deepEqual(creators, []);
});

test('radar search limit is twenty searches per user per rolling hour', () => {
  const requests = new Map();
  for (let count = 0; count < MAX_RADAR_SEARCHES_PER_HOUR; count += 1) {
    assert.equal(allowRadarSearch(requests, 7, now + count), true);
  }
  assert.equal(allowRadarSearch(requests, 7, now + 20), false);
  assert.equal(allowRadarSearch(requests, 8, now + 20), true);
  assert.equal(
    allowRadarSearch(requests, 7, now + RADAR_SEARCH_WINDOW_MS),
    true,
  );
});

test('radar continuations are search-bound, time-limited, and capped separately', () => {
  const searches = new Map();
  const continuationTimes = new Map();
  const searchId = startRadarSearch(searches, 7, now);

  assert.equal(
    allowRadarContinuation(searches, continuationTimes, 7, 100, searchId, now + RADAR_CONTINUATION_WINDOW_MS),
    true,
  );
  assert.equal(
    allowRadarContinuation(searches, continuationTimes, 7, 100, searchId, now + RADAR_CONTINUATION_WINDOW_MS),
    false,
  );
  assert.equal(
    allowRadarContinuation(searches, continuationTimes, 7, 200, searchId, now + RADAR_CONTINUATION_WINDOW_MS),
    true,
  );
  assert.equal(
    allowRadarContinuation(searches, continuationTimes, 8, 100, searchId, now + 1),
    false,
  );

  const expiredSearchId = startRadarSearch(searches, 8, now);
  assert.equal(
    allowRadarContinuation(
      searches,
      continuationTimes,
      8,
      100,
      expiredSearchId,
      now + RADAR_CONTINUATION_WINDOW_MS + 1,
    ),
    false,
  );

  const cappedSearches = new Map();
  const cappedTimes = new Map();
  for (let count = 0; count < MAX_RADAR_CONTINUATIONS_PER_HOUR; count += 1) {
    const userSearchId = startRadarSearch(cappedSearches, 9, now + count);
    assert.equal(
      allowRadarContinuation(
        cappedSearches,
        cappedTimes,
        9,
        count % 2 === 0 ? 100 : 200,
        userSearchId,
        now + count,
      ),
      true,
    );
  }
  const overCapSearchId = startRadarSearch(cappedSearches, 9, now + 100);
  assert.equal(
    allowRadarContinuation(cappedSearches, cappedTimes, 9, 100, overCapSearchId, now + 100),
    false,
  );
  assert.equal(
    allowRadarContinuation(cappedSearches, cappedTimes, 10, 100, 'other-user-search', now + 100),
    false,
  );
});

test('socket authentication middleware rejects a missing session cookie', () => {
  const middleware = createSocketAuthMiddleware({
    parseCookies: () => ({}),
    sessionCookie: 'gallery_session',
    findSession: () => null,
  });
  let receivedError;
  middleware({ request: { headers: {} }, data: {} }, (error) => {
    receivedError = error;
  });

  assert.equal(receivedError?.data?.code, 'UNAUTHENTICATED');
});

test('socket authentication allows age-confirmed unverified users to browse', () => {
  const user = {
    id: 8,
    role: 'client',
    needsEmail: true,
    age_confirmed_at: Date.now(),
  };
  const middleware = createSocketAuthMiddleware({
    parseCookies: () => ({ gallery_session: 'session' }),
    sessionCookie: 'gallery_session',
    findSession: () => ({ id: 'session', user }),
  });
  const socket = { request: { headers: {} }, data: {} };
  let receivedError;
  middleware(socket, (error) => { receivedError = error; });

  assert.equal(receivedError, undefined);
  assert.equal(socket.data.user, user);
});

test('socket authentication rejects a session without age confirmation', () => {
  const middleware = createSocketAuthMiddleware({
    parseCookies: () => ({ gallery_session: 'session' }),
    sessionCookie: 'gallery_session',
    findSession: () => ({
      id: 'session',
      user: { id: 8, role: 'client', age_confirmed_at: null },
    }),
  });
  let receivedError;
  middleware({ request: { headers: {} }, data: {} }, (error) => {
    receivedError = error;
  });

  assert.equal(receivedError?.data?.code, 'UNAUTHENTICATED');
});

test('only an active completed Creator identity can enable availability', () => {
  assert.equal(canSetAvailability({
    activeIdentityId: 12,
    activeIdentityType: 'creator',
    creatorProfile: { id: 12 },
  }), true);
  assert.equal(canSetAvailability({
    activeIdentityId: 12,
    activeIdentityType: 'personal',
    creatorProfile: { id: 12 },
  }), false);
  assert.equal(canSetAvailability({
    activeIdentityId: 12,
    activeIdentityType: 'creator',
    creatorProfile: null,
  }), false);
});

test('positions older than three minutes are pruned', () => {
  const positions = new Map([
    [2, { lat: 1, lng: 2, updatedAt: now - LOCATION_TTL_MS - 1 }],
    [3, { lat: 3, lng: 4, updatedAt: now - LOCATION_TTL_MS }],
    [4, { lat: 5, lng: 6, updatedAt: now }],
  ]);

  assert.deepEqual(pruneStalePositions(positions, now), [2]);
  assert.deepEqual([...positions.keys()], [3, 4]);
});

test('location jump check rejects speeds above 60 km/h', () => {
  const previous = { lat: 0, lng: 0, updatedAt: now };
  assert.equal(MAX_LOCATION_SPEED_MPS, 60 / 3.6);
  assert.equal(
    hasImpossibleLocationJump(previous, {
      lat: 0,
      lng: 0.001,
      updatedAt: now + 1000,
    }),
    true,
  );
  assert.equal(
    hasImpossibleLocationJump(previous, {
      lat: 0,
      lng: 0.001,
      updatedAt: now + 8000,
    }),
    false,
  );
  assert.equal(hasImpossibleLocationJump(null, previous), false);
});

test('location accuracy is capped and adds uncertainty slack to speed checks', () => {
  const previous = {
    lat: 0,
    lng: 0,
    accuracy: 30,
    updatedAt: now,
  };
  assert.equal(parseReportedAccuracy(150), MAX_LOCATION_ACCURACY_METERS);
  assert.equal(parseReportedAccuracy(undefined), 0);
  assert.throws(() => parseReportedAccuracy(-1), /non-negative/);
  assert.throws(() => parseReportedAccuracy('30'), /non-negative/);
  assert.equal(
    hasImpossibleLocationJump(previous, {
      lat: 0,
      lng: 0.002,
      accuracy: 30,
      updatedAt: now + 10000,
    }),
    false,
  );
  assert.equal(
    hasImpossibleLocationJump(previous, {
      lat: 0,
      lng: 0.006,
      accuracy: 1000,
      updatedAt: now + 10000,
    }),
    true,
  );
});

test('position validation and per-user update limit reject invalid or early updates', () => {
  assert.deepEqual(parseSocketPosition({ latitude: 90, longitude: -180 }), {
    lat: 90,
    lng: -180,
    accuracy: 0,
  });
  assert.throws(
    () => parseSocketPosition({ latitude: 91, longitude: 0 }),
    /out of range/,
  );

  const lastUpdates = new Map();
  assert.equal(allowPositionUpdate(lastUpdates, 7, now), true);
  assert.equal(allowPositionUpdate(lastUpdates, 7, now + 4999), false);
  assert.equal(allowPositionUpdate(lastUpdates, 7, now + 5000), true);
});

test('radar results order by stable hash, not exact distance within a band', () => {
  const crypto = require('node:crypto');
  const positions = new Map([
    [2, { lat: 0, lng: 0.0001, updatedAt: now }],
    [3, { lat: 0, lng: 0.0002, updatedAt: now }],
    [4, { lat: 0, lng: 0.0003, updatedAt: now }],
  ]);
  const devices = [
    makeDevice(2, 'photographer', true),
    makeDevice(3, 'photographer', true),
    makeDevice(4, 'photographer', true),
  ];
  const query = {
    requesterId: 1,
    requesterPosition: { lat: 0, lng: 0 },
    radius: 200,
    positions,
    devices,
    sessionId: 'order-session',
    isBlockedBetween: () => false,
    now,
  };
  const creators = getNearbyCreators(query);
  // HMAC('order-session', creatorId) sorts 1002 < 1004 < 1003; distance order
  // would be 1002, 1003, 1004. All three are in the same 50 m band.
  const expectedOrder = [1002, 1003, 1004].sort((first, second) => {
    const firstKey = crypto.createHmac('sha256', 'order-session').update(String(first)).digest('hex');
    const secondKey = crypto.createHmac('sha256', 'order-session').update(String(second)).digest('hex');
    return firstKey < secondKey ? -1 : 1;
  });
  assert.deepEqual(creators.map((creator) => creator.id), expectedOrder);
  assert.notDeepEqual(creators.map((creator) => creator.id), [1002, 1003, 1004]);
  assert.deepEqual(creators.map((creator) => creator.distance), [50, 50, 50]);
  assert.deepEqual(
    getNearbyCreators(query).map((creator) => creator.id),
    creators.map((creator) => creator.id),
  );
});
