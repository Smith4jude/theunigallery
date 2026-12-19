export function normalizeUsername(value) {
  if (typeof value !== 'string') return ''
  return value.normalize('NFKC').trim().toLowerCase()
}