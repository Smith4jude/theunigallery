export function getMapSearchFeedback(feedback) {
  if (!feedback || typeof feedback !== 'object') return null

  if (feedback.status === 'searching') {
    return {
      status: 'searching',
      message: 'Searching for people nearby…',
      retryable: false,
      transient: false,
    }
  }

  if (feedback.status === 'success' &&
      Number.isSafeInteger(feedback.count) && feedback.count > 0) {
    return {
      status: 'success',
      message: feedback.count === 1
        ? 'Found 1 person nearby.'
        : `Found ${feedback.count} people nearby.`,
      retryable: false,
      transient: true,
    }
  }

  if (feedback.status === 'no-results') {
    return {
      status: 'no-results',
      message: 'No one nearby right now. Try again later.',
      retryable: false,
      transient: true,
    }
  }

  if (feedback.status === 'network-error') {
    return {
      status: 'network-error',
      message: "Couldn't reach the server. Please try again.",
      retryable: true,
      transient: true,
    }
  }

  return null
}

export function shouldShowMapSearchFeedback({
  isSearchResult,
  searchPending,
  recoveryPending,
}) {
  return isSearchResult === true &&
    (searchPending === true || recoveryPending === true)
}
