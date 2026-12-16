'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createActionRateLimiter } = require('../rate-limit');

test('per-minute window blocks at the limit and reports retryAfterSeconds', () => {
  const limiter = createActionRateLimiter();
  const start = 1700000000000;
  const limits = { perMinute: 3, perHour: 10 };

  assert.equal(limiter.take('u:1:booking-request', limits, start).allowed, true);
  assert.equal(limiter.take('u:1:booking-request', limits, start + 1000).allowed, true);
  assert.equal(limiter.take('u:1:booking-request', limits, start + 2000).allowed, true);

  const blocked = limiter.take('u:1:booking-request', limits, start + 10000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 50);

  // Denied attempts do not consume quota: once the window slides, allowed again.
  assert.equal(limiter.take('u:1:booking-request', limits, start + 61000).allowed, true);
});

test('per-hour window blocks independently of the minute window', () => {
  const limiter = createActionRateLimiter();
  const start = 1700000000000;
  const limits = { perMinute: 100, perHour: 3 };

  assert.equal(limiter.take('u:2:post-creation', limits, start).allowed, true);
  assert.equal(limiter.take('u:2:post-creation', limits, start + 61000).allowed, true);
  assert.equal(limiter.take('u:2:post-creation', limits, start + 122000).allowed, true);

  const blocked = limiter.take('u:2:post-creation', limits, start + 183000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 3600 - 183);
});

test('buckets are isolated per key', () => {
  const limiter = createActionRateLimiter();
  const start = 1700000000000;
  const limits = { perMinute: 1, perHour: 100 };

  assert.equal(limiter.take('u:1:save-creator', limits, start).allowed, true);
  assert.equal(limiter.take('u:1:save-creator', limits, start).allowed, false);
  assert.equal(limiter.take('u:2:save-creator', limits, start).allowed, true);
  assert.equal(limiter.take('u:1:booking-request', limits, start).allowed, true);
  assert.equal(limiter.take('ip:203.0.113.7:save-creator', limits, start).allowed, true);
});
