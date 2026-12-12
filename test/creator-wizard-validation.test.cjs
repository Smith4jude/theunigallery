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

test('creator wizard Pricing validation allows an empty price and enforces the category range', async () => {
  const { creatorPriceRange, validateCreatorPricing } = await loadValidation();
  assert.equal(validateCreatorPricing({ hourlyPrice: '' }), '');
  assert.equal(validateCreatorPricing({ hourlyPrice: '150.50', category: 'Photographer' }), '');
  assert.equal(validateCreatorPricing({ hourlyPrice: '3000', category: 'Videographer' }), '');
  const photographer = creatorPriceRange('Photographer');
  assert.ok(photographer.maxMinor > 0);
  assert.match(
    validateCreatorPricing({
      hourlyPrice: String((photographer.maxMinor + 1) / 100),
      category: 'Photographer',
    }),
    /For Photographer, the hourly price must be between GH₵50 and GH₵2,000/,
  );
  assert.match(
    validateCreatorPricing({ hourlyPrice: '12.345', category: 'Portrait' }),
    /decimal places/,
  );
  assert.match(
    validateCreatorPricing({ hourlyPrice: 'abc', category: 'Portrait' }),
    /decimal places/,
  );
});
