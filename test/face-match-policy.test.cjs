'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  FACE_MATCH_SCAN_WINDOW_MS,
  FACE_REFERENCE_CHANGE_INTERVAL_MS,
  MAX_FACE_MATCH_PHOTOS_PER_SEARCH,
  MAX_FACE_MATCH_SCANS_PER_DAY,
  canChangeFaceReference,
  faceMatchEnabled,
  parseFaceCount,
  pruneScanTimes,
} = require('../face-match-policy');

test('FACE_MATCH_ENABLED is off by default and only exact true enables it', () => {
  assert.equal(faceMatchEnabled({}), false);
  assert.equal(faceMatchEnabled({ FACE_MATCH_ENABLED: '' }), false);
  assert.equal(faceMatchEnabled({ FACE_MATCH_ENABLED: 'TRUE' }), false);
  assert.equal(faceMatchEnabled({ FACE_MATCH_ENABLED: '1' }), false);
  assert.equal(faceMatchEnabled({ FACE_MATCH_ENABLED: 'true' }), true);
});

test('face match limits are 5 scans per rolling day and 40 photos per search', () => {
  assert.equal(MAX_FACE_MATCH_SCANS_PER_DAY, 5);
  assert.equal(MAX_FACE_MATCH_PHOTOS_PER_SEARCH, 40);
  assert.equal(FACE_MATCH_SCAN_WINDOW_MS, 24 * 60 * 60 * 1000);
  const now = 1_800_000_000_000;
  assert.deepEqual(
    pruneScanTimes([now - FACE_MATCH_SCAN_WINDOW_MS, now - 1000, now], now),
    [now - 1000, now],
  );
});

test('a stored reference photo can change at most once every 30 days', () => {
  const now = 1_800_000_000_000;
  assert.equal(canChangeFaceReference(null, now), true);
  assert.equal(canChangeFaceReference(undefined, now), true);
  assert.equal(canChangeFaceReference(now - FACE_REFERENCE_CHANGE_INTERVAL_MS + 1, now), false);
  assert.equal(canChangeFaceReference(now - FACE_REFERENCE_CHANGE_INTERVAL_MS, now), true);
});

test('parseFaceCount accepts JSON and plain integer replies only', () => {
  assert.equal(parseFaceCount('{"faceCount":1}'), 1);
  assert.equal(parseFaceCount(' {"faceCount" : 2} '), 2);
  assert.equal(parseFaceCount('0'), 0);
  assert.equal(parseFaceCount('one face'), null);
  assert.equal(parseFaceCount('{"faceCount":"1"}'), null);
  assert.equal(parseFaceCount(null), null);
});
