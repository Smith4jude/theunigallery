'use strict';

const CREATOR_PRICE_MAX_MINOR = 500_000;

class CreatorPriceValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CreatorPriceValidationError';
  }
}

function parseHourlyRateMinor(body, currentValue = null) {
  if (body.hourlyRateMinor !== undefined) {
    if (body.hourlyRateMinor === null) return null;
    if (typeof body.hourlyRateMinor !== 'number' ||
        !Number.isInteger(body.hourlyRateMinor) ||
        body.hourlyRateMinor < 1 ||
        body.hourlyRateMinor > CREATOR_PRICE_MAX_MINOR) {
      throw new CreatorPriceValidationError(
        'Hourly price must be a positive amount in minor currency units.',
      );
    }
    return body.hourlyRateMinor;
  }

  if (body.hourlyRate !== undefined) {
    if (body.hourlyRate === null || body.hourlyRate === 0) return null;
    if (typeof body.hourlyRate !== 'number' ||
        !Number.isInteger(body.hourlyRate) ||
        body.hourlyRate < 1 ||
        body.hourlyRate > CREATOR_PRICE_MAX_MINOR / 100) {
      throw new CreatorPriceValidationError(
        `Hourly price must be a whole amount up to ${CREATOR_PRICE_MAX_MINOR / 100}.`,
      );
    }
    return body.hourlyRate * 100;
  }
  return currentValue;
}

module.exports = {
  CREATOR_PRICE_MAX_MINOR,
  CreatorPriceValidationError,
  parseHourlyRateMinor,
};
