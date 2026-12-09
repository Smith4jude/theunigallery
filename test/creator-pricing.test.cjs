'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  CreatorPriceValidationError,
  parseHourlyRateMinor,
} = require('../creator-pricing');

test('Creator hourly price accepts the GH₵5,000 ceiling and rejects invalid boundaries', () => {
  assert.equal(parseHourlyRateMinor({ hourlyRateMinor: 500_000 }), 500_000);
  for (const hourlyRateMinor of [500_001, 0, -1]) {
    assert.throws(
      () => parseHourlyRateMinor({ hourlyRateMinor }),
      CreatorPriceValidationError,
    );
  }
});
