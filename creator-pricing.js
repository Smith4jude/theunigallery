'use strict';

const priceLimits = require('./react-client/src/lib/creatorPriceLimits.json');

class CreatorPriceValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CreatorPriceValidationError';
  }
}

const ABSOLUTE_CREATOR_PRICE_MAX_MINOR = 500_000;

function creatorPriceRange(category = '') {
  const range = priceLimits.categories[category] || priceLimits.default;
  return {
    minMinor: range.minMinor,
    maxMinor: Math.min(range.maxMinor, ABSOLUTE_CREATOR_PRICE_MAX_MINOR),
  };
}

function formatCreatorPriceMinor(minor) {
  const amount = Number(minor) / 100;
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function priceRangeMessage(category, range) {
  const label = category || 'this category';
  return `For ${label}, the hourly price must be between ${priceLimits.currencySymbol}${formatCreatorPriceMinor(range.minMinor)} and ${priceLimits.currencySymbol}${formatCreatorPriceMinor(range.maxMinor)}, or leave it empty.`;
}

function parseHourlyRateMinor(body, currentValue = null, category = '') {
  let value;
  if (body.hourlyRateMinor !== undefined) {
    if (body.hourlyRateMinor === null) return null;
    if (typeof body.hourlyRateMinor !== 'number' ||
        !Number.isInteger(body.hourlyRateMinor)) {
      throw new CreatorPriceValidationError(
        'Hourly price must be a positive amount in minor currency units.',
      );
    }
    value = body.hourlyRateMinor;
  } else if (body.hourlyRate !== undefined) {
    if (body.hourlyRate === null || body.hourlyRate === 0) return null;
    if (typeof body.hourlyRate !== 'number' ||
        !Number.isInteger(body.hourlyRate)) {
      throw new CreatorPriceValidationError(
        'Hourly price must be a whole amount.',
      );
    }
    value = body.hourlyRate * 100;
  } else {
    if (currentValue === null || currentValue === undefined) return null;
    const range = creatorPriceRange(category);
    if (!Number.isInteger(currentValue) ||
        currentValue < range.minMinor || currentValue > range.maxMinor) {
      throw new CreatorPriceValidationError(priceRangeMessage(category, range));
    }
    return currentValue;
  }

  if (value < 1) {
    throw new CreatorPriceValidationError(
      'Hourly price must be a positive amount in minor currency units.',
    );
  }
  const range = creatorPriceRange(category);
  if (value < range.minMinor || value > range.maxMinor) {
    throw new CreatorPriceValidationError(priceRangeMessage(category, range));
  }
  return value;
}

function placeholderPriceCategories(limits = priceLimits) {
  const names = [];
  if (limits.default?.placeholder === true) names.push('default');
  for (const [category, range] of Object.entries(limits.categories || {})) {
    if (range?.placeholder === true) names.push(category);
  }
  return names;
}

// In production the server must not start while the approved per-category
// limits are still placeholders. Development and tests are unaffected.
function assertProductionPriceLimits(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const placeholders = placeholderPriceCategories();
  if (priceLimits.status === 'SET BEFORE LAUNCH' || placeholders.length > 0) {
    const where = placeholders.length > 0
      ? placeholders.join(', ')
      : 'the default limits';
    throw new Error(
      'Creator price limits are still marked SET BEFORE LAUNCH in creatorPriceLimits.json ' +
      `(${where}). Set the approved per-category min/max values before starting in production.`,
    );
  }
}

module.exports = {
  ABSOLUTE_CREATOR_PRICE_MAX_MINOR,
  CREATOR_PRICE_LIMITS: priceLimits,
  CreatorPriceValidationError,
  assertProductionPriceLimits,
  creatorPriceRange,
  formatCreatorPriceMinor,
  parseHourlyRateMinor,
  placeholderPriceCategories,
};
