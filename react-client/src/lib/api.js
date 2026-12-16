const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

export class ApiError extends Error {
  constructor(message, status, retryAfterSeconds) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export async function requestJson(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...options.headers,
    },
  })
  const data = await response.json().catch(() => null)

  if (!response.ok || data?.ok === false) {
    const message = response.status === 429
      ? data?.error || 'Too many requests. Please wait a moment and try again.'
      : data?.error || 'The request could not be completed.'
    throw new ApiError(message, response.status, data?.retryAfterSeconds)
  }

  return data
}

export function getErrorMessage(error, fallback = 'The request could not be completed.') {
  let message
  if (error instanceof TypeError) {
    message = 'Cannot reach the server. Check your connection and try again.'
  } else if (error instanceof ApiError && error.status === 403 &&
      /creator profile|creator mode|switch to/i.test(error.message)) {
    message = 'Switch to your Creator profile to do this.'
  } else {
    message = error instanceof Error ? error.message : fallback
  }
  const retryAfterSeconds = error?.retryAfterSeconds
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return `${message} Please wait ${retryAfterSeconds}s and try again.`
  }
  return message
}
