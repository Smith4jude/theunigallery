// Map filter pills only narrow the results that are already loaded. They never
// start a radar search: tapping one must not spend a search from the hourly
// limit or prompt for location.
import { normalizeUsername } from '../lib/username.js'

export function filterNearbyUsers(users, searchTerm, filter = 'all') {
  const normalizedTerm = normalizeUsername(searchTerm)
  return users.filter((nearbyUser) => {
    const isCreator = Boolean(nearbyUser?.businessName)
    const matchesFilter = filter === 'creators'
      ? isCreator
      : filter === 'friends'
        ? !isCreator
        : true
    const username = typeof nearbyUser?.username === 'string'
      ? normalizeUsername(nearbyUser.username)
      : ''
    return matchesFilter && (!normalizedTerm || username === normalizedTerm)
  })
}
