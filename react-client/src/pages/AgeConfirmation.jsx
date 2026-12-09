import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import { useAuth } from '../context/useAuth.js'
import { getErrorMessage, requestJson } from '../lib/api.js'

function safeRedirectPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') ||
      value.startsWith('//') || value.includes('\\')) {
    return '/home'
  }
  return value
}

export default function AgeConfirmation() {
  const navigate = useNavigate()
  const { user, loading, logout, refreshSession } = useAuth()
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)

  if (loading) return <main className="uni-screen"><p className="status-text">Loading...</p></main>
  if (!user) return <Navigate to="/login" replace />
  if (user.ageConfirmed) {
    const target = user.role
      ? '/home'
      : user.emailVerified
        ? '/who-are-you'
        : user.email
          ? '/verify-email'
          : '/home'
    return <Navigate to={target} replace />
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setIsSubmitting(true)
    try {
      const data = await requestJson('/api/account/age-confirm', {
        method: 'POST',
        body: JSON.stringify({ confirmed: true }),
      })
      const session = await refreshSession()
      if (!session.authenticated || !session.user?.ageConfirmed) {
        throw new Error('Age confirmation was saved, but your session could not be refreshed.')
      }
      navigate(safeRedirectPath(data.redirect), { replace: true })
    } catch (submitError) {
      setError(getErrorMessage(submitError, 'Could not save your age confirmation.'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleLogout() {
    setError('')
    setIsLoggingOut(true)
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch (logoutError) {
      setError(getErrorMessage(logoutError, 'Could not log out.'))
    } finally {
      setIsLoggingOut(false)
    }
  }

  return (
    <main className="uni-screen uni-auth uni-auth-flow">
      <section className="glass-card uni-auth__card">
        <Brand />
        <form className="uni-auth__form" onSubmit={handleSubmit}>
          <h1>CONFIRM YOUR AGE</h1>
          <p>To continue using TheUniGallery, confirm that you are at least 18 years old.</p>
          <label className="uni-auth__remember">
            <input name="ageConfirmed" type="checkbox" required />
            <span>I confirm that I am 18 years or older.</span>
          </label>
          <p className="uni-auth__error" role="alert">{error}</p>
          <button
            className="pill-button"
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'SAVING...' : 'CONFIRM AND CONTINUE'}
          </button>
          <p>If you are under 18, sign out instead of confirming.</p>
          <button
            className="uni-auth-flow__back"
            type="button"
            onClick={handleLogout}
            disabled={isLoggingOut}
          >
            {isLoggingOut ? 'Signing out...' : 'Sign out'}
          </button>
        </form>
      </section>
    </main>
  )
}
