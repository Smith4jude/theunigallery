const FRIENDS_EMPTY_STATES = {
  sharingOff: {
    key: 'sharing-off',
    message: "You're hidden. Turn on sharing to see friends nearby.",
    buttonLabel: 'Turn on Sharing',
    action: 'sharing',
    icon: 'eyeOff',
  },
  noFriends: {
    key: 'no-friends',
    message: "You haven't added friends yet.",
    buttonLabel: 'Find Friends',
    action: 'find-friends',
    icon: 'userPlus',
  },
  noFriendsNearby: {
    key: 'no-friends-nearby',
    message: 'None of your friends are on the map right now.',
    buttonLabel: 'Try Again',
    action: 'retry-search',
    icon: 'refresh',
  },
}

export function getFriendsFilterEmptyState({
  isSharingActive,
  friendCount,
  nearbyFriendCount,
  radarSearchCompleted,
  isSearching,
  isSearchActive,
}) {
  if (!isSharingActive) return FRIENDS_EMPTY_STATES.sharingOff
  if (friendCount === 0) return FRIENDS_EMPTY_STATES.noFriends
  if (friendCount > 0 && nearbyFriendCount === 0 &&
      radarSearchCompleted && !isSearching && !isSearchActive) {
    return FRIENDS_EMPTY_STATES.noFriendsNearby
  }
  return null
}
