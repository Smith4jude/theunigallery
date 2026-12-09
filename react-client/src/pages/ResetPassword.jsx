import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Brand from '../components/Brand.jsx'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

export default function ResetPassword() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (window.location.search) {
      window.history.replaceState(window.history.state, '', window.location.pathname)
    }
  }, [])

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (newPassword.length < 8 || newPassword.length > 128) {
      setError('Password must be between 8 and 128 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (!token) {
      setError('This reset link is invalid or has expired.')
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/api/password-reset/confirm`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not update your password. Try again.')
      }
      window.location.assign('/login?password-updated=1')
    } catch (submitError) {
      setError(submitError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : submitError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="uni-screen uni-auth uni-auth-flow">
      <section className="glass-card uni-auth__card">
        <Brand />
        <form className="uni-auth__form" onSubmit={handleSubmit}>
          <h1>RESET PASSWORD</h1>
          <label>
            <span>New password</span>
            <input
              className="uni-input"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              required
            />
          </label>
          <label>
            <span>Confirm password</span>
            <input
              className="uni-input"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
            />
          </label>
          <p className="uni-auth__error" role="alert">{error}</p>
          <button
            className="pill-button"
            type="submit"
            disabled={isSubmitting || !token}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'UPDATING...' : 'UPDATE PASSWORD'}
          </button>
          {!token && <Link className="uni-auth-flow__back" to="/forgot-password">Request a new link</Link>}
        </form>
      </section>
    </main>
  )
}
