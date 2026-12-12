export function formatAvailabilityTime(expiresAt) {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null
  return new Date(expiresAt)
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .toLowerCase()
}
