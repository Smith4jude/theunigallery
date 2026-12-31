import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import { useAuth } from '../context/useAuth.js'
import { getErrorMessage, requestJson } from '../lib/api.js'

function normalizeUsernameInput(value) {
  const trimmed = String(value ?? '').trim()
  return trimmed.normalize ? trimmed.normalize('NFKC').toLowerCase() : trimmed.toLowerCase()
}

export default function GoogleOnboarding() {
  const location = useLocation()
  const navigate = useNavigate()
  const { refreshSession } = useAuth()
  const onboardingToken = location.state?.onboardingToken
  const email = location.state?.email
  const remember = location.state?.remember === true
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [username, setUsername] = useState('')
  const [usernameHintShown, setUsernameHintShown] = useState(false)

  if (typeof onboardingToken !== 'string' || typeof email !== 'string') {
    return <Navigate to="/login" replace />
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setIsSubmitting(true)
    const formData = new FormData(event.currentTarget)

    try {
      await requestJson('/api/auth/google/onboarding', {
        method: 'POST',
        body: JSON.stringify({
          onboardingToken,
          username: normalizeUsernameInput(username || String(formData.get('username') ?? '')),
          displayName: String(formData.get('displayName') ?? '').trim(),
          ageConsent: formData.get('ageConsent') === 'on',
          termsAccepted: formData.get('termsAccepted') === 'on',
          privacyAccepted: formData.get('termsAccepted') === 'on',
          remember,
        }),
      })
      const session = await refreshSession()
      if (!session.authenticated) {
        throw new Error('Account created, but the session could not be verified. Please log in.')
      }
      navigate('/who-are-you', { replace: true })
    } catch (submitError) {
      setError(getErrorMessage(submitError, 'Could not finish setting up your account.'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="uni-screen uni-auth uni-register">
      <section className="glass-card uni-auth__card uni-register__card">
        <Brand />
        <form className="uni-register__form" onSubmit={handleSubmit}>
          <h1>FINISH YOUR ACCOUNT</h1>
          <p className="uni-register__intro">Google verified this email address:</p>
          <p className="uni-google-onboarding__email">{email}</p>

          <label>
            <span>Username</span>
            <input
              className="uni-input"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck="false"
              minLength="3"
              maxLength="32"
              required
              value={username}
              onChange={(event) => {
                // Keep typed case in the box; conversion shown underneath.
                let raw = event.target.value
                if (raw.startsWith('@')) raw = raw.slice(1)
                setUsername(raw)
                setUsernameHintShown(Boolean(normalizeUsernameInput(raw)) && raw.trim() !== normalizeUsernameInput(raw))
                setError('')
              }}
            />
            <span className="uni-register__help">3–32 letters, numbers, dots, underscores, or hyphens. We'll convert any uppercase to lowercase.</span>
            {usernameHintShown && normalizeUsernameInput(username) && (
              <span className="uni-register__hint" aria-live="polite">
                Converted to @{normalizeUsernameInput(username)} — usernames are lowercase.
              </span>
            )}
          </label>

          <label>
            <span>Display name</span>
            <input
              className="uni-input"
              name="displayName"
              type="text"
              autoComplete="name"
              minLength="2"
              maxLength="40"
              required
            />
            <span className="uni-register__help">2–40 characters. Google profile names are not used.</span>
          </label>

          <label className="uni-register__age-confirmation">
            <input name="ageConsent" type="checkbox" required />
            <span>I confirm that I am 18 years or older.</span>
          </label>
          <label className="uni-register__age-confirmation">
            <input name="termsAccepted" type="checkbox" required />
            <span>
              I agree to the{' '}
              <Link to="/terms-of-service">Terms of Service</Link> and{' '}
              <Link to="/privacy-policy">Privacy Policy</Link>.
            </span>
          </label>

          <p className="uni-auth__error" role="alert" aria-live="polite">{error}</p>
          <button
            className="pill-button"
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'SAVING ACCOUNT…' : 'CONTINUE'}
          </button>
        </form>
      </section>
    </main>
  )
}
