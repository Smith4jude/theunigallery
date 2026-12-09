import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import { useAuth } from '../context/useAuth.js'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

export default function AddEmail() {
  const navigate = useNavigate()
  const { user, refreshSession, logout } = useAuth()
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  if (!user) return <Navigate to="/login" replace />
  if (!user.needsEmail) {
    return <Navigate
      to={user.emailVerified ? (user.role ? '/home' : '/who-are-you') : '/verify-email'}
      replace
    />
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    const normalizedEmail = email.trim().toLowerCase()
    if (!isValidEmail(normalizedEmail)) {
      setError('Enter a valid email address.')
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/api/account/email`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not save your email. Try again.')
      }
      const session = await refreshSession()
      if (!session.authenticated) {
        throw new Error('Email saved, but your session could not be verified. Please sign in again.')
      }
      navigate(data.redirect || '/verify-email', {
        replace: true,
        state: {
          verificationEmailMessage: data.verificationEmailMessage || '',
          resendCooldownSeconds: data.resendCooldownSeconds || 0,
        },
      })
    } catch (submitError) {
      setError(submitError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : submitError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleLogout() {
    setError('')
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch (logoutError) {
      setError(logoutError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : logoutError instanceof Error
          ? logoutError.message
          : 'Could not log out.')
    }
  }

  return (
    <main className="uni-screen uni-auth uni-auth-flow">
      <section className="glass-card uni-auth__card">
        <Brand />
        <form className="uni-auth__form" onSubmit={handleSubmit}>
          <h1>ADD YOUR EMAIL</h1>
          <p className="uni-auth-flow__copy">Add an email to secure your account and reset your password.</p>
          <label>
            <span>Email</span>
            <input
              className="uni-input"
              type="email"
              name="email"
              autoComplete="email"
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <p className="uni-auth__error" role="alert">{error}</p>
          <button className="pill-button" type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'SAVING...' : 'SAVE EMAIL'}
          </button>
          <button className="uni-auth-flow__back" onClick={() => void handleLogout()} type="button">
            Log out
          </button>
        </form>
      </section>
    </main>
  )
}
