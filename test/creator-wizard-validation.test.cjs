'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const moduleUrl = new URL(
  '../react-client/src/lib/creatorWizardValidation.js',
  `file://${path.join(__dirname, 'placeholder').replace(/\\/g, '/')}`,
);

async function loadValidation() {
  return import(moduleUrl.href);
}

test('creator wizard Basics validation reports every missing required field', async () => {
  const { validateCreatorBasics } = await loadValidation();
  const errors = validateCreatorBasics({
    hasPhoto: false,
    businessName: 'A',
    category: '',
    bio: 'x'.repeat(501),
    nameAvailability: 'idle',
  });
  assert.match(errors.photo, /photo/i);
  assert.match(errors.businessName, /2 to 60/);
  assert.match(errors.category, /category/i);
  assert.match(errors.bio, /500/);
});

test('creator wizard Basics accepts a complete step and blocks taken or checking names', async () => {
  const { validateCreatorBasics } = await loadValidation();
  const base = {
    hasPhoto: true,
    businessName: 'Test Studio',
    category: 'Portrait',
    bio: '',
    nameAvailability: 'available',
  };
  assert.deepEqual(validateCreatorBasics(base), {});
  assert.match(
    validateCreatorBasics({ ...base, nameAvailability: 'taken' }).businessName,
    /already in use/,
  );
  assert.match(
    validateCreatorBasics({ ...base, nameAvailability: 'checking' }).businessName,
    /Checking/,
  );
});

test('creator wizard Pricing validation enforces format, cap and bookings prerequisite', async () => {
  const { validateCreatorPricing } = await loadValidation();
  assert.equal(validateCreatorPricing({ hourlyPrice: '', acceptBookings: false }), '');
  assert.equal(validateCreatorPricing({ hourlyPrice: '150.50', acceptBookings: true }), '');
  assert.equal(validateCreatorPricing({ hourlyPrice: '5000', acceptBookings: true }), '');
  assert.match(
    validateCreatorPricing({ hourlyPrice: '', acceptBookings: true }),
    /hourly price/i,
  );
  assert.match(
    validateCreatorPricing({ hourlyPrice: '5000.01', acceptBookings: false }),
    /GH₵5,000/,
  );
  assert.match(
    validateCreatorPricing({ hourlyPrice: '12.345', acceptBookings: false }),
    /decimal places/,
  );
  assert.match(
    validateCreatorPricing({ hourlyPrice: 'abc', acceptBookings: false }),
    /decimal places/,
  );
});
