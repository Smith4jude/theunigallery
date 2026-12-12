import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Brand from './components/Brand.jsx'
import SocialIcon from './components/SocialIcon.jsx'
import { useAuth } from './context/useAuth.js'
import {
  completeGoogleAuthorization,
  requestGoogleAuthorizationCode,
} from './lib/googleAuth.js'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function isValidPhone(phone) {
  if (!phone) return true
  if (phone.length > 40 || !/^\+?[0-9\s().-]+$/.test(phone)) return false
  const digitCount = phone.replace(/\D/g, '').length
  return digitCount >= 7 && digitCount <= 15
}

function Register() {
  const navigate = useNavigate()
  const location = useLocation()
  const { refreshSession } = useAuth()
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(
    location.state?.registrationExpired
      ? 'Your registration expired. Create a new request to continue.'
      : '',
  )
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [googleError, setGoogleError] = useState('')

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setNotice('')

    const formData = new FormData(event.currentTarget)
    const username = String(formData.get('username') ?? '').trim()
    const displayName = String(formData.get('displayName') ?? '').trim()
    const email = String(formData.get('email') ?? '').trim().toLowerCase()
    const password = String(formData.get('password') ?? '')
    const phone = String(formData.get('phone') ?? '').trim()
    const ageConsent = formData.get('ageConsent') === 'on'
    const termsAccepted = formData.get('termsAccepted') === 'on'

    if (displayName.length < 2 || displayName.length > 40 ||
        !/[\p{L}\p{N}]/u.test(displayName) || /[<>]/u.test(displayName)) {
      setError('Display name must be 2–40 characters and include a letter or number.')
      return
    }
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
      setError('Username must be 3–32 lowercase letters, numbers, dots, underscores, or hyphens.')
      return
    }
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.')
      return
    }
    if (password.length < 8 || password.length > 128) {
      setError('Password must be between 8 and 128 characters.')
      return
    }
    if (!isValidPhone(phone)) {
      setError('Phone must contain 7 to 15 digits and use only common phone-number punctuation.')
      return
    }
    if (!ageConsent) {
      setError('Confirm that you are 18 or older to create an account.')
      return
    }
    if (!termsAccepted) {
      setError('Agree to the Terms of Service and Privacy Policy to create an account.')
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/register`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          displayName,
          email,
          password,
          phone,
          ageConsent,
          termsAccepted,
          privacyAccepted: termsAccepted,
        }),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not create your account.')
      }

      const target = typeof data.redirect === 'string' &&
        data.redirect.startsWith('/') &&
        !data.redirect.startsWith('//') &&
        !data.redirect.includes('\\')
        ? data.redirect
        : '/verify-email'
      navigate(target, {
        replace: true,
        state: {
          pendingRegistration: true,
          registrationEmail: email,
          verificationEmailMessage: data.verificationEmailMessage || '',
          resendCooldownSeconds: data.resendCooldownSeconds || 0,
        },
      })
    } catch (submitError) {
      setError(submitError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : submitError.message)
      setIsSubmitting(false)
    }
  }

  async function handleGoogleSignUp() {
    setGoogleError('')
    setGoogleBusy(true)
    try {
      const authorization = await requestGoogleAuthorizationCode('login')
      const data = await completeGoogleAuthorization(authorization)
      if (data.requiresOnboarding) {
        navigate('/google-onboarding', {
          state: {
            onboardingToken: data.onboardingToken,
            email: data.email,
            remember: false,
          },
        })
        return
      }
      const session = await refreshSession()
      if (!session.authenticated) {
        throw new Error('Google sign-in succeeded, but the session could not be verified. Retry.')
      }
      navigate(data.redirect || '/home', { replace: true })
    } catch (signInError) {
      setGoogleError(signInError instanceof TypeError
        ? 'Cannot reach the server. Check your connection, then retry Google sign-in.'
        : signInError.message)
    } finally {
      setGoogleBusy(false)
    }
  }

  return (
    <main className="uni-screen uni-auth uni-register">
      <section className="glass-card uni-auth__card uni-register__card">
        <Brand />
        <form className="uni-register__form" onSubmit={handleSubmit}>
          <h1>CREATE YOUR ACCOUNT</h1>
          <p className="uni-register__intro">Join TheUniGallery.</p>

          <fieldset className="uni-register__group">
            <legend>About you</legend>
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
            <span className="uni-register__help">Don't put your address or location here.</span>
          </label>

          <label>
            <span>Username</span>
            <input
              className="uni-input"
              name="username"
              type="text"
              autoComplete="username"
              minLength="3"
              maxLength="32"
              required
            />
            <span className="uni-register__help">3–32 lowercase letters, numbers, dots, underscores, or hyphens.</span>
          </label>

          <label>
            <span>Phone <span className="uni-register__help">(optional)</span></span>
            <input
              className="uni-input"
              name="phone"
              type="tel"
              maxLength="40"
              autoComplete="tel"
            />
          </label>
          </fieldset>

          <fieldset className="uni-register__group">
            <legend>Sign-in details</legend>
          <label>
            <span>Email</span>
            <input
              className="uni-input"
              name="email"
              type="email"
              autoComplete="email"
              maxLength="254"
              required
            />
          </label>

          <label>
            <span>Password</span>
            <span className="uni-register__password">
              <input
                className="uni-input"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                minLength="8"
                maxLength="128"
                required
              />
              <button
                className="uni-auth__password-toggle"
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
              >
                {showPassword ? 'HIDE' : 'SHOW'}
              </button>
            </span>
            <span className="uni-register__help">Use at least 8 characters.</span>
          </label>
          </fieldset>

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
            {isSubmitting ? 'CREATING ACCOUNT...' : 'CREATE ACCOUNT'}
          </button>
        </form>
        <div className="uni-register__social-section">
          <p className="uni-auth__notice" role="status">{notice}</p>
          <div className="uni-register__social-divider"><span>or</span></div>
          <button
            aria-busy={googleBusy}
            aria-label="Continue with Google"
            className="uni-google-button"
            disabled={googleBusy}
            onClick={() => void handleGoogleSignUp()}
            type="button"
          >
            <SocialIcon provider="google" />
            <span>{googleBusy ? 'Connecting to Google…' : 'Continue with Google'}</span>
          </button>
          {googleError && (
            <div className="uni-auth__google-error">
              <p role="alert">{googleError}</p>
              <button
                className="uni-google-retry"
                disabled={googleBusy}
                onClick={() => void handleGoogleSignUp()}
                type="button"
              >
                Retry
              </button>
            </div>
          )}
        </div>
        <Link className="uni-auth__register" to="/login">
          ALREADY HAVE AN ACCOUNT? <span>LOG IN</span>
        </Link>
      </section>
    </main>
  )
}

export default Register
