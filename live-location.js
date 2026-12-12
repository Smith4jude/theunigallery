'use strict';

const crypto = require('node:crypto');
const { getPreciseDistance } = require('geolib');

const LOCATION_TTL_MS = 3 * 60 * 1000;
const POSITION_UPDATE_INTERVAL_MS = 5 * 1000;
const MAX_LOCATION_SPEED_MPS = 60 / 3.6;
const MAX_LOCATION_ACCURACY_METERS = 100;
const RADAR_SEARCH_WINDOW_MS = 60 * 60 * 1000;
const MAX_RADAR_SEARCHES_PER_HOUR = 20;
const RADAR_CONTINUATION_WINDOW_MS = 30 * 1000;
const MAX_RADAR_CONTINUATIONS_PER_HOUR = 40;
const RADAR_RADII = [50, 100, 200];
const RADAR_CONTINUATION_RADII = [100, 200];

function parseSocketPosition(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('A location object is required.');
  }
  const { latitude, longitude } = payload;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) ||
      latitude < -90 || latitude > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) ||
      longitude < -180 || longitude > 180) {
    throw new TypeError('Latitude and longitude are out of range.');
  }
  return {
    lat: latitude,
    lng: longitude,
    accuracy: parseReportedAccuracy(payload.accuracy),
  };
}

function parseReportedAccuracy(accuracy) {
  if (accuracy === undefined) return 0;
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0) {
    throw new TypeError('Accuracy must be a non-negative number of meters.');
  }
  return Math.min(accuracy, MAX_LOCATION_ACCURACY_METERS);
}

function locationAccuracy(position) {
  return Number.isFinite(position?.accuracy) && position.accuracy >= 0
    ? Math.min(position.accuracy, MAX_LOCATION_ACCURACY_METERS)
    : 0;
}

function allowPositionUpdate(lastUpdateTimes, userId, now) {
  const previous = lastUpdateTimes.get(userId);
  if (previous !== undefined && now - previous < POSITION_UPDATE_INTERVAL_MS) {
    return false;
  }
  lastUpdateTimes.set(userId, now);
  return true;
}

function hasImpossibleLocationJump(previousPosition, nextPosition) {
  if (!previousPosition ||
      !Number.isFinite(previousPosition.lat) ||
      !Number.isFinite(previousPosition.lng) ||
      !Number.isFinite(previousPosition.updatedAt)) {
    return false;
  }

  const elapsedSeconds = (nextPosition.updatedAt - previousPosition.updatedAt) / 1000;
  const distanceMeters = getPreciseDistance(
    { latitude: previousPosition.lat, longitude: previousPosition.lng },
    { latitude: nextPosition.lat, longitude: nextPosition.lng },
  );
  if (distanceMeters === 0) return false;
  if (elapsedSeconds < 0) return true;
  const accuracySlackMeters =
    locationAccuracy(previousPosition) + locationAccuracy(nextPosition);
  return distanceMeters >
    (MAX_LOCATION_SPEED_MPS * elapsedSeconds) + accuracySlackMeters;
}

function allowRadarSearch(searchTimes, userId, now = Date.now()) {
  const recent = (searchTimes.get(userId) || [])
    .filter((time) => now - time < RADAR_SEARCH_WINDOW_MS);
  if (recent.length >= MAX_RADAR_SEARCHES_PER_HOUR) {
    searchTimes.set(userId, recent);
    return false;
  }
  recent.push(now);
  searchTimes.set(userId, recent);
  return true;
}

function startRadarSearch(searches, userId, now = Date.now()) {
  const searchId = crypto.randomBytes(16).toString('hex');
  searches.set(searchId, {
    userId,
    searchId,
    startedAt: now,
    usedRadii: new Set(),
  });
  return searchId;
}

function allowRadarContinuation(
  searches,
  continuationTimes,
  userId,
  radius,
  searchId,
  now = Date.now(),
) {
  const recent = (continuationTimes.get(userId) || [])
    .filter((time) => now - time < RADAR_SEARCH_WINDOW_MS);
  if (recent.length >= MAX_RADAR_CONTINUATIONS_PER_HOUR) {
    continuationTimes.set(userId, recent);
    return false;
  }
  recent.push(now);
  continuationTimes.set(userId, recent);

  const search = searches.get(searchId);
  if (!search ||
      search.userId !== userId ||
      typeof searchId !== 'string' ||
      search.searchId !== searchId ||
      !RADAR_CONTINUATION_RADII.includes(radius) ||
      now < search.startedAt ||
      now - search.startedAt > RADAR_CONTINUATION_WINDOW_MS ||
      search.usedRadii.has(radius)) {
    return false;
  }
  search.usedRadii.add(radius);
  return true;
}

function canSetAvailability(user) {
  return user?.activeIdentityType === 'creator' &&
    user?.creatorProfile?.id === user?.activeIdentityId;
}

function clearCreatorAvailability(userId, devices, positions) {
  const removed = positions.delete(userId);
  const device = devices.find((candidate) => candidate.userId === userId);
  if (device) {
    device.available = false;
    device.availableUntil = null;
    device.online = false;
    device.lat = null;
    device.lng = null;
    device.accuracy = null;
  }
  return removed;
}

function sessionAngle(sessionId, userId) {
  const value = crypto.createHmac('sha256', sessionId)
    .update(String(userId))
    .digest()
    .readUInt32BE(0);
  return (value / 0x100000000) * 360;
}

// Stable per-session ordering key. Results are ordered by this hash of the
// entity ID, never by exact distance, so list order reveals nothing about
// who is closer within a ring band.
function stableRadarOrderKey(sessionId, entityId) {
  return crypto.createHmac('sha256', String(sessionId || 'radar'))
    .update(String(entityId))
    .digest('hex');
}

function getNearbyCreators({
  requesterId,
  requesterPosition,
  radius,
  positions,
  devices,
  sessionId,
  isBlockedBetween,
  includeCreator,
  now = Date.now(),
}) {
  if (typeof isBlockedBetween !== 'function') {
    throw new TypeError('An account block lookup is required for radar searches.');
  }
  if (includeCreator !== undefined && typeof includeCreator !== 'function') {
    throw new TypeError('Creator radar filtering must be a function.');
  }
  if (!RADAR_RADII.includes(radius)) {
    throw new RangeError('Radar radius must be 50, 100, or 200 meters.');
  }
  const requester = parseSocketPosition({
    latitude: requesterPosition?.lat,
    longitude: requesterPosition?.lng,
  });
  const results = [];

  for (const [userId, position] of positions) {
    if (userId === requesterId ||
        !Number.isFinite(position.lat) ||
        !Number.isFinite(position.lng) ||
        !Number.isFinite(position.updatedAt) ||
        now - position.updatedAt > LOCATION_TTL_MS) {
      continue;
    }

    const device = devices.find((candidate) =>
      candidate.userId === userId &&
      Number.isSafeInteger(candidate.creatorProfileId) &&
      candidate.available === true &&
      candidate.online === true &&
      Number.isSafeInteger(candidate.availableUntil) &&
      candidate.availableUntil > now);
    if (!device || isBlockedBetween(requesterId, userId) ||
        (includeCreator && !includeCreator(userId))) continue;

    const exactDistance = getPreciseDistance(
      { latitude: requester.lat, longitude: requester.lng },
      { latitude: position.lat, longitude: position.lng },
    );
    if (exactDistance > radius) continue;

    results.push({
      exactDistance,
      orderKey: stableRadarOrderKey(sessionId, device.creatorProfileId),
      creator: {
        id: device.creatorProfileId,
        businessName: device.businessName,
        username: device.username,
        category: device.category,
        photoUrl: `/photographer/${device.creatorProfileId}/photo`,
        acceptBookings: device.acceptBookings === true,
        hourlyRate: Number.isFinite(device.hourlyRate) ? device.hourlyRate : null,
        availableUntil: device.availableUntil,
        distance: exactDistance <= 50 ? 50 : exactDistance <= 100 ? 100 : 200,
        angle: sessionAngle(sessionId, device.creatorProfileId),
      },
    });
  }

  return results
    .sort((first, second) => (first.orderKey < second.orderKey ? -1 : first.orderKey > second.orderKey ? 1 : 0))
    .map(({ creator }) => creator);
}

function getNearbyStudents({
  requesterId,
  requesterPosition,
  radius,
  positions,
  devices,
  isBlockedBetween,
  hasAcceptedFriendship,
  requesterIdentityType,
  requesterIsSharing,
  sessionId,
  now = Date.now(),
}) {
  if (typeof isBlockedBetween !== 'function') {
    throw new TypeError('An account block lookup is required for radar searches.');
  }
  if (typeof hasAcceptedFriendship !== 'function') {
    throw new TypeError('An accepted friendship lookup is required for radar searches.');
  }
  if (typeof requesterIsSharing !== 'boolean') {
    throw new TypeError('A requester sharing lookup is required for radar searches.');
  }
  if (!RADAR_RADII.includes(radius)) {
    throw new RangeError('Radar radius must be 50, 100, or 200 meters.');
  }
  if (requesterIdentityType !== 'personal' || !requesterIsSharing) return [];
  const requester = parseSocketPosition({
    latitude: requesterPosition?.lat,
    longitude: requesterPosition?.lng,
  });
  const results = [];

  for (const [userId, position] of positions) {
    if (userId === requesterId ||
        !Number.isFinite(position.lat) ||
        !Number.isFinite(position.lng) ||
        !Number.isFinite(position.updatedAt) ||
        now - position.updatedAt > LOCATION_TTL_MS) {
      continue;
    }

    const device = devices.find((candidate) =>
      candidate.userId === userId &&
      Number.isSafeInteger(candidate.personalProfileId) &&
      candidate.personalSharingMode === 'friends' &&
      Number.isFinite(candidate.personalSharingExpiresAt) &&
      candidate.personalSharingExpiresAt > now &&
      candidate.emailVerified === true);
    if (!device || isBlockedBetween(requesterId, userId) ||
        !hasAcceptedFriendship(requesterId, userId)) continue;

    const exactDistance = getPreciseDistance(
      { latitude: requester.lat, longitude: requester.lng },
      { latitude: position.lat, longitude: position.lng },
    );
    if (exactDistance > radius) continue;

    results.push({
      exactDistance,
      orderKey: stableRadarOrderKey(sessionId, device.personalProfileId),
      student: {
        id: device.personalProfileId,
        type: 'personal',
        roleBadge: 'Student',
        displayName: device.spot || device.username,
        username: device.username,
        photoUrl: device.hasPersonalPhoto
          ? `/identity/${device.personalProfileId}/photo`
          : null,
        ringBand: exactDistance <= 50 ? 50 : exactDistance <= 100 ? 100 : 200,
      },
    });
  }

  return results
    .sort((first, second) => (first.orderKey < second.orderKey ? -1 : first.orderKey > second.orderKey ? 1 : 0))
    .map(({ student }) => student);
}

function pruneStalePositions(positions, now = Date.now()) {
  const removed = [];
  for (const [userId, position] of positions) {
    if (!Number.isFinite(position.updatedAt) ||
        now - position.updatedAt > LOCATION_TTL_MS) {
      positions.delete(userId);
      removed.push(userId);
    }
  }
  return removed;
}

function createSocketAuthMiddleware({ parseCookies, sessionCookie, findSession }) {
  return (socket, next) => {
    const cookies = parseCookies(socket.request.headers.cookie || '');
    const sessionId = cookies[sessionCookie];
    const session = sessionId ? findSession(sessionId) : null;
    if (!session?.user?.id || !session.user.role || session.user.role === 'admin' ||
        !Number.isSafeInteger(session.user.age_confirmed_at) ||
        session.user.age_confirmed_at <= 0) {
      const error = new Error('Authentication required.');
      error.data = { code: 'UNAUTHENTICATED' };
      next(error);
      return;
    }

    socket.data.sessionId = session.id;
    socket.data.userId = session.user.id;
    socket.data.user = session.user;
    next();
  };
}

module.exports = {
  LOCATION_TTL_MS,
  MAX_LOCATION_ACCURACY_METERS,
  MAX_LOCATION_SPEED_MPS,
  MAX_RADAR_CONTINUATIONS_PER_HOUR,
  MAX_RADAR_SEARCHES_PER_HOUR,
  POSITION_UPDATE_INTERVAL_MS,
  RADAR_CONTINUATION_WINDOW_MS,
  RADAR_SEARCH_WINDOW_MS,
  RADAR_RADII,
  allowRadarSearch,
  allowRadarContinuation,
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
};
