'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  GEMINI_BILLING_MESSAGE,
  geminiBillingBlock,
} = require('../gemini-policy');

test('production face matching is blocked until billing is confirmed', () => {
  assert.equal(
    geminiBillingBlock({ NODE_ENV: 'production' }),
    GEMINI_BILLING_MESSAGE,
  );
  assert.equal(
    geminiBillingBlock({ NODE_ENV: 'production', GEMINI_BILLING_CONFIRMED: 'false' }),
    GEMINI_BILLING_MESSAGE,
  );
  assert.equal(
    geminiBillingBlock({ NODE_ENV: 'production', GEMINI_BILLING_CONFIRMED: 'true' }),
    null,
  );
});

test('non-production environments are never blocked by the billing policy', () => {
  assert.equal(geminiBillingBlock({ NODE_ENV: 'test' }), null);
  assert.equal(geminiBillingBlock({ NODE_ENV: 'development' }), null);
  assert.equal(geminiBillingBlock({}), null);
});

test('billing block message explains the requirement without any key material', () => {
  assert.match(GEMINI_BILLING_MESSAGE, /billing is confirmed/);
  assert.match(GEMINI_BILLING_MESSAGE, /GEMINI_BILLING_CONFIRMED=true/);
  assert.doesNotMatch(GEMINI_BILLING_MESSAGE, /AIza|api[_-]?key\s*[:=]\s*\S+/i);
});
