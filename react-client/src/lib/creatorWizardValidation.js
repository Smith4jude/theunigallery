// Pure validation helpers for the Become a Creator wizard.
// The server re-validates the whole profile on save; these mirror its rules
// so each step can fail fast with inline messages.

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

export function validateCreatorPricing({ hourlyPrice = '', acceptBookings = false } = {}) {
  const trimmed = String(hourlyPrice).trim()
  if (trimmed === '') {
    return acceptBookings ? 'Set an hourly price before accepting bookings.' : ''
  }
  const hourlyRateMinor = Math.round(Number(trimmed) * 100)
  if (!Number.isSafeInteger(hourlyRateMinor) ||
      hourlyRateMinor < 1 ||
      hourlyRateMinor > 500_000 ||
      !/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return 'Enter an hourly price with up to two decimal places (GH₵5,000 maximum).'
  }
  return ''
}
