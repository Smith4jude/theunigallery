// Pure validation helpers for the Become a Creator wizard.
// The server re-validates the whole profile on save; these mirror its rules
// so each step can fail fast with inline messages.

import priceLimits from './creatorPriceLimits.json' with { type: 'json' }

export function creatorPriceRange(category = '') {
  const range = priceLimits.categories[category] || priceLimits.default
  return {
    minMinor: range.minMinor,
    maxMinor: Math.min(range.maxMinor, 500_000),
  }
}

export function formatCreatorPriceMinor(minor) {
  const amount = Number(minor) / 100
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })
}

export function validateCreatorBasics({
  hasPhoto = false,
  businessName = '',
  category = '',
  bio = '',
  nameAvailability = 'idle',
} = {}) {
  const errors = {}
  if (!hasPhoto) {
    errors.photo = 'Add a Creator profile photo.'
  }
  const nameLength = Array.from(businessName.trim()).length
  if (nameLength < 2 || nameLength > 60) {
    errors.businessName = 'Business name must be 2 to 60 characters.'
  } else if (nameAvailability === 'taken') {
    errors.businessName = 'That business name is already in use.'
  } else if (nameAvailability === 'checking') {
    errors.businessName = 'Checking business name availability…'
  }
  if (!category) {
    errors.category = 'Choose a Creator category to continue.'
  }
  if (Array.from(bio).length > 500) {
    errors.bio = 'Bio must be 500 characters or fewer.'
  }
  return errors
}

export function validateCreatorPricing({ hourlyPrice = '', category = '' } = {}) {
  const trimmed = String(hourlyPrice).trim()
  if (trimmed === '') return ''
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return 'Enter an hourly price with up to two decimal places, or leave it empty.'
  }
  const hourlyRateMinor = Math.round(Number(trimmed) * 100)
  const range = creatorPriceRange(category)
  if (!Number.isSafeInteger(hourlyRateMinor) ||
      hourlyRateMinor < range.minMinor ||
      hourlyRateMinor > range.maxMinor) {
    const label = category || 'this category'
    return `For ${label}, the hourly price must be between ${priceLimits.currencySymbol}${formatCreatorPriceMinor(range.minMinor)} and ${priceLimits.currencySymbol}${formatCreatorPriceMinor(range.maxMinor)}, or leave it empty.`
  }
  return ''
}
