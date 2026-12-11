'use strict';

const GEMINI_BILLING_MESSAGE =
  'Gemini face matching is disabled in production until billing is confirmed ' +
  'for the project that owns the Gemini API key. Set GEMINI_BILLING_CONFIRMED=true ' +
  'only after enabling billing on that project.';

// Returns a human-readable block message, or null when face matching may run.
// In production the billing must be explicitly confirmed; other environments
// are never blocked by this policy.
function geminiBillingBlock(env = process.env) {
  if (env.NODE_ENV !== 'production') return null;
  return env.GEMINI_BILLING_CONFIRMED === 'true' ? null : GEMINI_BILLING_MESSAGE;
}

module.exports = {
  GEMINI_BILLING_MESSAGE,
  geminiBillingBlock,
};
