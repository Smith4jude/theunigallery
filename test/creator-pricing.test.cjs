'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  ABSOLUTE_CREATOR_PRICE_MAX_MINOR,
  CREATOR_PRICE_LIMITS,
  CreatorPriceValidationError,
  assertProductionPriceLimits,
  creatorPriceRange,
  parseHourlyRateMinor,
  placeholderPriceCategories,
} = require('../creator-pricing');

const EXPECTED_RANGES = {
  Photographer: [5000, 200000],
  Videographer: [10000, 300000],
  Event: [15000, 500000],
  Portrait: [5000, 150000],
  Landscape: [7500, 250000],
};

test('Creator hourly price accepts an empty price', () => {
  assert.equal(parseHourlyRateMinor({}), null);
  assert.equal(parseHourlyRateMinor({ hourlyRateMinor: null }), null);
  assert.equal(parseHourlyRateMinor({ hourlyRate: 0 }), null);
});

test('each category accepts its minimum and maximum and rejects just outside', () => {
  for (const [category, [minMinor, maxMinor]] of Object.entries(EXPECTED_RANGES)) {
    assert.deepEqual(creatorPriceRange(category), { minMinor, maxMinor });
    assert.equal(parseHourlyRateMinor({ hourlyRateMinor: minMinor }, null, category), minMinor);
    assert.equal(parseHourlyRateMinor({ hourlyRateMinor: maxMinor }, null, category), maxMinor);
    assert.throws(
      () => parseHourlyRateMinor({ hourlyRateMinor: minMinor - 1 }, null, category),
      CreatorPriceValidationError,
    );
    assert.throws(
      () => parseHourlyRateMinor({ hourlyRateMinor: maxMinor + 1 }, null, category),
      CreatorPriceValidationError,
    );
  }
});

test('the absolute GH₵5,000 ceiling applies on top of the category range', () => {
  assert.equal(ABSOLUTE_CREATOR_PRICE_MAX_MINOR, 500000);
  assert.equal(parseHourlyRateMinor({ hourlyRateMinor: 500000 }, null, 'Event'), 500000);
  assert.throws(
    () => parseHourlyRateMinor({ hourlyRateMinor: 500001 }, null, 'Event'),
    CreatorPriceValidationError,
  );
});

test('out-of-range message names the category range in GH₵', () => {
  assert.throws(
    () => parseHourlyRateMinor({ hourlyRateMinor: 4999 }, null, 'Portrait'),
    /For Portrait, the hourly price must be between GH₵50 and GH₵1,500/,
  );
  assert.throws(
    () => parseHourlyRateMinor({ hourlyRate: 5001 }, null, 'Photographer'),
    /For Photographer, the hourly price must be between GH₵50 and GH₵2,000/,
  );
});

test('the default entry matches the Photographer range', () => {
  assert.deepEqual(creatorPriceRange(''), { minMinor: 5000, maxMinor: 200000 });
  assert.deepEqual(creatorPriceRange('UnknownCategory'), { minMinor: 5000, maxMinor: 200000 });
  assert.equal(parseHourlyRateMinor({ hourlyRateMinor: 5000 }, null, 'UnknownCategory'), 5000);
  assert.throws(
    () => parseHourlyRateMinor({ hourlyRateMinor: 4999 }, null, 'UnknownCategory'),
    CreatorPriceValidationError,
  );
});

test('changing category re-checks a legacy saved price against the new range', () => {
  // Legacy Portrait price below the new minimum: refused on next save.
  assert.throws(
    () => parseHourlyRateMinor({}, 4050, 'Portrait'),
    CreatorPriceValidationError,
  );
  // Same legacy value inside the new range is kept.
  assert.equal(parseHourlyRateMinor({}, 10000, 'Portrait'), 10000);
  // A price valid for Portrait but above Landscape minimum is fine there too,
  // while Event rejects it as below its minimum.
  assert.throws(
    () => parseHourlyRateMinor({}, 10000, 'Event'),
    CreatorPriceValidationError,
  );
});

test('malformed hourly prices are rejected', () => {
  for (const hourlyRate of [10.5, '20', true]) {
    assert.throws(
      () => parseHourlyRateMinor({ hourlyRate }),
      CreatorPriceValidationError,
    );
  }
  for (const hourlyRateMinor of [0, -1, 1.5]) {
    assert.throws(
      () => parseHourlyRateMinor({ hourlyRateMinor }),
      CreatorPriceValidationError,
    );
  }
});

test('price limits are real values: no placeholders remain and production passes', () => {
  assert.equal(CREATOR_PRICE_LIMITS.status, 'ACTIVE');
  assert.deepEqual(placeholderPriceCategories(), []);
  assert.equal(assertProductionPriceLimits({ NODE_ENV: 'production' }), undefined);
  assert.equal(assertProductionPriceLimits({ NODE_ENV: 'development' }), undefined);
  assert.equal(assertProductionPriceLimits({ NODE_ENV: 'test' }), undefined);
});
