import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import EmailVerificationNotice from '../components/EmailVerificationNotice.jsx'
import { useAuth } from '../context/useAuth.js'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

const ROLES = [
  {
    id: 'student',
    label: 'STUDENT',
    description: 'Find creators and your photos',
    icon: '🎓',
  },
  {
    id: 'creator',
    label: 'DIGITAL CREATOR',
    description: 'Get discovered and booked',
    icon: '📸',
  },
]

export default function WhoAreYou() {
  const navigate = useNavigate()
  const { user, refreshSession } = useAuth()
  const [role, setRole] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  // While a successful submit is navigating away, isSubmitting stays true so
  // this guard does not race the redirect: refreshSession updates user.role
  // before the navigation transition commits, and without the guard being
  // skipped a new Creator would be sent to /home instead of /creator-setup.
  if ((user?.role === 'client' || user?.role === 'photographer') && !isSubmitting) {
    return <Navigate to="/home" replace />
  }

  if (!user?.emailVerified) {
    return (
      <main className="uni-screen uni-role-screen">
        <section className="glass-card uni-role__card uni-role__verification">
          <Brand />
          <h1>VERIFY YOUR EMAIL</h1>
          <p>Choose Student or Digital Creator after your email is verified.</p>
          <EmailVerificationNotice email={user?.email} />
        </section>
      </main>
    )
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (!role || isSubmitting) return

    setError('')
    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/api/role`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not save your role.')
      }

      const session = await refreshSession()
      if (!session.authenticated || session.user?.role !== data.user?.role) {
        throw new Error('Your role was saved, but your session could not be refreshed.')
      }

      if (data.next === 'creator-setup') {
        navigate('/creator-setup', { replace: true })
      } else {
        navigate('/home', { replace: true, state: { openProfile: true } })
      }
    } catch (submitError) {
      // On success the component unmounts after navigation, so only an error
      // re-enables the form; resetting isSubmitting before navigation commits
      // would let the role guard above redirect a new Creator to /home.
      setIsSubmitting(false)
      setError(submitError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : submitError instanceof Error
          ? submitError.message
          : 'Could not save your role.')
    }
  }

  return (
    <main className="uni-screen uni-role-screen">
      <section className="glass-card uni-role__card">
        <Brand />
        <h1>WHO ARE YOU</h1>
        <form className="uni-role__form" onSubmit={handleSubmit}>
          <fieldset className="uni-role__choices">
            <legend className="sr-only">Choose your role</legend>
            {ROLES.map((option) => (
              <label
                key={option.id}
                className={`uni-role__choice${role === option.id ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  name="role"
                  value={option.id}
                  checked={role === option.id}
                  onChange={() => {
                    setRole(option.id)
                  }}
                />
                <span className="uni-role__art" aria-hidden="true">{option.icon}</span>
                <span className="uni-role__label">{option.label}</span>
                <span className="uni-role__blurb">{option.description}</span>
                {role === option.id && <span className="uni-role__check" aria-label="Selected">✓</span>}
              </label>
            ))}
          </fieldset>
          <p className="uni-auth__error" role="alert" aria-live="polite">{error}</p>
          <button
            className="pill-button"
            type="submit"
            disabled={!role || isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'SAVING...' : 'NEXT'}
          </button>
        </form>
      </section>
    </main>
  )
}
