import { useState } from 'react'
import { Link } from 'react-router-dom'
import Brand from '../components/Brand.jsx'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')
const RESET_MESSAGE = "If that email has an account, we've sent a link."

function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    const normalizedEmail = email.trim().toLowerCase()
    if (!isValidEmail(normalizedEmail)) {
      setError('Enter a valid email address.')
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/api/password-reset`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not send the reset link. Try again.')
      }
      setNotice(data.message || RESET_MESSAGE)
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
          <h1>FORGOT PASSWORD</h1>
          <p className="uni-auth-flow__copy">Enter the email linked to your account.</p>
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
          <p className="uni-auth__notice" role="status">{notice}</p>
          <button className="pill-button" type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'SENDING...' : 'SEND RESET LINK'}
          </button>
          <Link className="uni-auth-flow__back" to="/login">Back to login</Link>
        </form>
      </section>
    </main>
  )
}
