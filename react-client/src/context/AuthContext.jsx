import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AuthContext from './authContext.js'
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

function getSessionErrorMessage(error) {
  if (error instanceof TypeError) return 'Cannot reach the server. Check your connection.'
  return error instanceof Error ? error.message : 'Server problem. Please try again.'
}

async function requestSession() {
  const response = await fetch(`${API_BASE}/api/session`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  })
  if (response.status === 401) return { authenticated: false, user: null }

  let data
  try {
    data = await response.json()
  } catch {
    throw new Error('Server returned an invalid response.')
  }
  if (!response.ok) throw new Error(data?.error || 'Server problem. Please try again.')
  if (data?.authenticated !== true || !data.user) {
    throw new Error('Server returned an invalid session response.')
  }
  return data
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const userRef = useRef(null)
  const [loading, setLoading] = useState(true)
  const [sessionError, setSessionError] = useState('')

  const refreshSession = useCallback(async () => {
    // Background refreshes (sharing/availability/identity changes) must
    // not flip RequireAuth to its loading screen and blink the whole app.
    if (!userRef.current) setLoading(true)
    setSessionError('')
    try {
      const data = await requestSession()
      userRef.current = data.user
      setUser(data.user)
      return data
    } catch (error) {
      userRef.current = null
      setUser(null)
      setSessionError(getSessionErrorMessage(error))
      return { authenticated: false, user: null }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    requestSession()
      .then((data) => {
        if (active) {
          userRef.current = data.user
          setUser(data.user)
          setSessionError('')
        }
      })
      .catch((error) => {
        if (active) {
          setUser(null)
          setSessionError(getSessionErrorMessage(error))
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  const login = useCallback(async (username, password, remember = false) => {
    const response = await fetch(`${API_BASE}/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, remember }),
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }

    if (response.status === 429) {
      throw new Error(data?.error || 'Too many login attempts. Try again soon.')
    }
    if (!response.ok || !data?.ok) {
      throw new Error(data?.error || 'Could not log in.')
    }

    const session = await refreshSession()
    if (!session.authenticated) {
      throw new Error('Login succeeded, but the session could not be verified. Check the API origin and cookie settings.')
    }
    return data
  }, [refreshSession])

  const logout = useCallback(async () => {
    const response = await fetch(`${API_BASE}/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }

    if (!response.ok || !data?.ok) {
      throw new Error(data?.error || 'Could not log out.')
    }

    userRef.current = null
    setUser(null)
    setSessionError('')
    return data
  }, [])

  const value = useMemo(
    () => ({ user, loading, sessionError, login, logout, refreshSession }),
    [user, loading, sessionError, login, logout, refreshSession],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
