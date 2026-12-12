'use strict';

const MAX_FACE_MATCH_SCANS_PER_DAY = 5;
const FACE_MATCH_SCAN_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_FACE_MATCH_PHOTOS_PER_SEARCH = 40;
const FACE_REFERENCE_CHANGE_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

const FACE_MATCH_UNAVAILABLE_MESSAGE = 'Find My Photos is not available.';
const FACE_MATCH_BILLING_MESSAGE =
  'Find My Photos is disabled until billing is confirmed for the project that owns the Gemini API key.';

function faceMatchEnabled(env = process.env) {
  return env.FACE_MATCH_ENABLED === 'true';
}

function canChangeFaceReference(referenceUpdatedAt, now = Date.now()) {
  if (!Number.isSafeInteger(referenceUpdatedAt) || referenceUpdatedAt <= 0) return true;
  return now - referenceUpdatedAt >= FACE_REFERENCE_CHANGE_INTERVAL_MS;
}

function parseFaceCount(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && Number.isSafeInteger(parsed.faceCount)) return parsed.faceCount;
    if (Number.isSafeInteger(parsed)) return parsed;
  } catch {
    // Fall through to a plain-integer response.
  }
  return /^-?\d+$/.test(trimmed) ? Number(trimmed) : null;
}

function pruneScanTimes(times, now, windowMs = FACE_MATCH_SCAN_WINDOW_MS) {
  return (times || []).filter((time) => now - time < windowMs);
}

module.exports = {
  FACE_MATCH_BILLING_MESSAGE,
  FACE_MATCH_SCAN_WINDOW_MS,
  FACE_MATCH_UNAVAILABLE_MESSAGE,
  FACE_REFERENCE_CHANGE_INTERVAL_MS,
  MAX_FACE_MATCH_PHOTOS_PER_SEARCH,
  MAX_FACE_MATCH_SCANS_PER_DAY,
  canChangeFaceReference,
  faceMatchEnabled,
  parseFaceCount,
  pruneScanTimes,
};
