'use strict';

function createActionRateLimiter() {
  const buckets = new Map();
  return {
    take(key, { perMinute = null, perHour = null } = {}, now = Date.now()) {
      const windows = [];
      if (perMinute) windows.push({ limit: perMinute, windowMs: 60 * 1000 });
      if (perHour) windows.push({ limit: perHour, windowMs: 60 * 60 * 1000 });
      const maxWindowMs = windows.length
        ? Math.max(...windows.map((window) => window.windowMs))
        : 60 * 1000;
      const bucket = (buckets.get(key) || []).filter((time) => now - time < maxWindowMs);
      buckets.set(key, bucket);
      for (const window of windows) {
        const inWindow = bucket.filter((time) => now - time < window.windowMs);
        if (inWindow.length >= window.limit) {
          return {
            allowed: false,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((inWindow[0] + window.windowMs - now) / 1000),
            ),
          };
        }
      }
      bucket.push(now);
      buckets.set(key, bucket);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

module.exports = { createActionRateLimiter };
