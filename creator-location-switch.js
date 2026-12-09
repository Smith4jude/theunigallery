'use strict';

function resetCreatorLocationForPersonalSwitch({
  userId,
  sessionId,
  devices,
  availablePositions,
  socketsByUserId,
  io,
  radarSearches,
  radarContinuationRequestTimes,
  disconnectSessionSockets,
  broadcastRadarUpdates,
}) {
  const device = devices.find((candidate) => candidate.userId === userId);
  if (device) {
    device.available = false;
    device.online = false;
    device.lat = null;
    device.lng = null;
    device.accuracy = null;
  }
  availablePositions.delete(userId);

  for (const socketId of socketsByUserId.get(userId) || []) {
    const socket = io?.sockets?.sockets?.get(socketId);
    if (!socket) continue;
    socket.data.location = null;
    socket.data.radarRadius = null;
    socket.data.radarSearchId = null;
  }

  for (const [searchId, search] of radarSearches) {
    if (search.userId === userId) radarSearches.delete(searchId);
  }
  radarContinuationRequestTimes.delete(userId);
  disconnectSessionSockets(sessionId);
  broadcastRadarUpdates();
}

module.exports = { resetCreatorLocationForPersonalSwitch };
