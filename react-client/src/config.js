import creatorPriceLimits from './lib/creatorPriceLimits.json' with { type: 'json' }

export const CURRENCY_SYMBOL = creatorPriceLimits.currencySymbol

// Free launch: hide all payment/paywall UI. Flip to true to restore paid flows.
// Server-side payment routes remain in the codebase behind the paymentsEnabled feature flag.
export const PAYMENTS_ENABLED = false
