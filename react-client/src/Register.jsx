import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Brand from './components/Brand.jsx'
import SocialIcon from './components/SocialIcon.jsx'
import { useAuth } from './context/useAuth.js'
import { completeGoogleAuthorization, requestGoogleAuthorizationCode } from './lib/googleAuth.js'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

const USERNAME_DEBOUNCE_MS = 300

function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function isValidPhone(phone) {
  if (!phone) return true
  if (phone.length > 40 || !/^\+?[0-9\s().-]+$/.test(phone)) return false
  const digitCount = phone.replace(/\D/g, '').length
  return digitCount >= 7 && digitCount <= 15
}

function normalizeUsernameInput(value) {
  const trimmed = value.trim()
  return trimmed.normalize ? trimmed.normalize('NFKC').toLowerCase() : trimmed.toLowerCase()
}

// Pure helper: build a suggestion from display name
function buildSuggestionFromDisplayName(displayName) {
  if (!displayName || displayName.length < 2) return null
  let s = displayName.toLowerCase().trim()
  s = s.replace(/\s+/g, '_')
  s = s.replace(/[^a-z0-9_-]/g, '')
  if (s.length < 3) return null
  if (s.length > 32) s = s.slice(0, 32)
  return s
}

function usernameFormatError(normalized) {
  if (normalized.length < 3 || normalized.length > 32) {
    return 'Username must be 3–32 characters.'
  }
  if (/[^a-z0-9_.-]/.test(normalized)) {
    return 'Use only letters, numbers, dots, underscores, or hyphens.'
  }
  return ''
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
  const [mode, setMode] = useState('register')
  const [inviteCode, setInviteCode] = useState('')
  const [waitlistEmail, setWaitlistEmail] = useState('')
  const [waitlistRoleIntent, setWaitlistRoleIntent] = useState('student')
  const [waitlistCampusTag, setWaitlistCampusTag] = useState('')
  const [waitlistBusy, setWaitlistBusy] = useState(false)
  const [waitlistNotice, setWaitlistNotice] = useState('')
  const [waitlistError, setWaitlistError] = useState('')
  const [inviteGateEnabled, setInviteGateEnabled] = useState(false)

  useEffect(() => {
    let active = true
    fetch(`${API_BASE}/api/public-config`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return
        const enabled = data.inviteGateEnabled === true
        setInviteGateEnabled(enabled)
        if (!enabled) setMode('register')
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  const [passwordStrength, setPasswordStrength] = useState('')

  const [displayName, setDisplayName] = useState('')
  const [username, setUsername] = useState('')
  const [usernameHintShown, setUsernameHintShown] = useState(false)
  // ready | checking | available | taken | error
  const [status, setStatus] = useState('ready')
  const [statusMessage, setStatusMessage] = useState('')
  const [suggestions, setSuggestions] = useState([])

  const latestUsernameRef = useRef('')
  const checkTimerRef = useRef(null)
  const checkControllerRef = useRef(null)

  function cancelPendingUsernameCheck() {
    if (checkTimerRef.current !== null) {
      clearTimeout(checkTimerRef.current)
      checkTimerRef.current = null
    }
    if (checkControllerRef.current) {
      checkControllerRef.current.abort()
      checkControllerRef.current = null
    }
  }

  function handlePasswordChange(e) {
    const value = e.target.value
    if (!value) {
      // No password entered yet — show no strength rating at all.
      setPasswordStrength('')
      return
    }
    let strength = 'weak'
    if (value.length >= 8) strength = 'fair'
    if (value.length >= 12 && /[0-9]/.test(value)) strength = 'strong'
    if (value.length >= 16 && /[0-9]/.test(value) && /[^a-z0-9]/.test(value)) strength = 'unbreakable'
    setPasswordStrength(strength)
  }

  useEffect(() => cancelPendingUsernameCheck, [])

  async function runUsernameCheck(target) {
    cancelPendingUsernameCheck()
    const controller = new AbortController()
    checkControllerRef.current = controller
    try {
      const response = await fetch(
        `${API_BASE}/api/username-availability?name=${encodeURIComponent(target)}`,
        { method: 'GET', credentials: 'include', signal: controller.signal },
      )
      if (latestUsernameRef.current !== target) return
      if (response.status === 429) {
        setStatus('error')
        setStatusMessage("Can't check right now. Try again shortly.")
        setSuggestions([])
        return
      }
      if (!response.ok) throw new Error('Network error')
      const data = await response.json()
      if (latestUsernameRef.current !== target) return
      if (data.available) {
        setStatus('available')
        setStatusMessage(`@${target} is available`)
        setSuggestions([])
      } else {
        setStatus('taken')
        setStatusMessage(`@${target} is taken. Try one of these:`)
        setSuggestions(Array.isArray(data.suggestions) ? data.suggestions.slice(0, 3) : [])
      }
    } catch (checkError) {
      if (checkError?.name === 'AbortError' || latestUsernameRef.current !== target) return
      setStatus('error')
      setStatusMessage("Can't check right now.")
      setSuggestions([])
    } finally {
      if (checkControllerRef.current === controller) checkControllerRef.current = null
    }
  }

  function scheduleUsernameCheck(normalized) {
    cancelPendingUsernameCheck()
    latestUsernameRef.current = normalized
    setSuggestions([])
    if (!normalized) {
      setStatus('ready')
      setStatusMessage('')
      return
    }
    const formatError = usernameFormatError(normalized)
    if (formatError) {
      setStatus('error')
      setStatusMessage(formatError)
      return
    }
    setStatus('checking')
    setStatusMessage('Checking availability…')
    const target = normalized
    checkTimerRef.current = setTimeout(() => {
      checkTimerRef.current = null
      void runUsernameCheck(target)
    }, USERNAME_DEBOUNCE_MS)
  }

  function handleUsernameChange(event) {
    // Keep the user's typed case in the box; the lowercase conversion is
    // shown underneath and is what gets checked/submitted.
    let raw = event.target.value
    if (raw.startsWith('@')) raw = raw.slice(1)
    const normalized = normalizeUsernameInput(raw)
    setUsername(raw)
    setUsernameHintShown(Boolean(normalized) && raw.trim() !== normalized)
    setError('')
    scheduleUsernameCheck(normalized)
  }

  function applyUsernameSuggestion(candidate) {
    const normalized = normalizeUsernameInput(String(candidate || ''))
    setUsername(normalized)
    setUsernameHintShown(false)
    setError('')
    scheduleUsernameCheck(normalized)
  }

  async function handleWaitlistSubmit(event) {
    event.preventDefault()
    setWaitlistError('')
    setWaitlistNotice('')
    const email = waitlistEmail.trim().toLowerCase()
    if (!isValidEmail(email)) {
      setWaitlistError('Enter a valid email address.')
      return
    }
    setWaitlistBusy(true)
    try {
      const response = await fetch(`${API_BASE}/api/waitlist`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          roleIntent: waitlistRoleIntent,
          campusTag: waitlistCampusTag,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setWaitlistError(data.error || 'Could not join the waitlist. Please try again.')
        return
      }
      setWaitlistNotice(data.message || "You're on the waitlist. We'll email you when the next wave opens.")
    } catch {
      setWaitlistError('Could not connect to server.')
    } finally {
      setWaitlistBusy(false)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setNotice('')

    const formData = new FormData(event.currentTarget)
    const submittedUsername = normalizeUsernameInput(String(formData.get('username') ?? ''))
    const submittedDisplayName = String(formData.get('displayName') ?? displayName).trim()
    const email = String(formData.get('email') ?? '').trim().toLowerCase()
    const password = String(formData.get('password') ?? '')
    const phone = String(formData.get('phone') ?? '').trim()
    const ageConsent = formData.get('ageConsent') === 'on'
    const termsAccepted = formData.get('termsAccepted') === 'on'

    if (submittedDisplayName.length < 2 || submittedDisplayName.length > 40 ||        !/[\p{L}\p{N}]/u.test(submittedDisplayName) || /[<>]/u.test(submittedDisplayName)) {
      setError('Display name must be 2–40 characters and include a letter or number.')
      return
    }
    const formatError = usernameFormatError(submittedUsername)
    if (formatError) {
      setError(formatError)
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
    if (submittedUsername !== latestUsernameRef.current || status !== 'available') {
      setError(status === 'checking'
        ? 'Wait for the username check to finish.'
        : (statusMessage || 'Choose an available username.'))
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/register`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: submittedUsername,
          displayName: submittedDisplayName,
          email,
          password,
          phone,
          ageConsent,
          termsAccepted,
        }),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (!response.ok || !data?.ok) {
        if (response.status === 409) {
          // Someone claimed the name between the availability check and submit.
          setStatus('taken')
          setStatusMessage(`@${submittedUsername} was just taken. Try another username.`)
          setSuggestions([])
        }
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

  const suggestedUsername = username ? null : buildSuggestionFromDisplayName(displayName)
  const usernameIsAvailable = status === 'available' && Boolean(username)
  const normalizedUsername = normalizeUsernameInput(username)

  return (
    <main className="uni-screen uni-auth uni-register">
      <section className="glass-card uni-auth__card uni-register__card">
        <Brand />
        <form className="uni-register__form" onSubmit={mode === 'waitlist' ? handleWaitlistSubmit : handleSubmit}>
          <h1>CREATE YOUR ACCOUNT</h1>
          <p className="uni-register__intro">Join TheUniGallery.</p>
          {inviteGateEnabled && (
          <div className="uni-register__mode-tabs" role="tablist" aria-label="Registration options">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={`uni-register__mode-tab${mode === 'register' ? ' is-active' : ''}`}
              onClick={() => { setMode('register'); setWaitlistError(''); setWaitlistNotice(''); }}
            >
              I have an invite
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'waitlist'}
              className={`uni-register__mode-tab${mode === 'waitlist' ? ' is-active' : ''}`}
              onClick={() => { setMode('waitlist'); setError(''); setNotice(''); }}
            >
              Join waitlist
            </button>
          </div>
          )}
          {mode === 'waitlist' ? (
            <fieldset className="uni-register__group">
              <legend>Join the waitlist</legend>
              <label>
                <span>Email</span>
                <input
                  className="uni-input"
                  type="email"
                  autoComplete="email"
                  required
                  value={waitlistEmail}
                  onChange={(event) => setWaitlistEmail(event.target.value)}
                />
              </label>
              <label>
                <span>I am joining as</span>
                <select
                  className="uni-input"
                  value={waitlistRoleIntent}
                  onChange={(event) => setWaitlistRoleIntent(event.target.value)}
                >
                  <option value="student">Student</option>
                  <option value="creator">Digital Creator</option>
                </select>
              </label>
              <label>
                <span>Campus (optional)</span>
                <input
                  className="uni-input"
                  type="text"
                  maxLength="80"
                  value={waitlistCampusTag}
                  onChange={(event) => setWaitlistCampusTag(event.target.value)}
                  placeholder="e.g. KNUST"
                />
              </label>
              {waitlistError && <div className="uni-auth__error" role="alert">{waitlistError}</div>}
              {waitlistNotice && <div className="uni-auth__notice" role="status">{waitlistNotice}</div>}
              <button className="btn-primary uni-auth__submit" type="submit" disabled={waitlistBusy}>
                {waitlistBusy ? 'Joining...' : 'JOIN WAITLIST'}
              </button>
              <p className="uni-auth__hint">We&apos;ll let you know when the next wave opens.</p>
            </fieldset>
          ) : (
          <>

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
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <span className="uni-register__help">Don't put your address or location here.</span>
            </label>

            <div className="uni-register__field">
              <label htmlFor="register-username">
                <span>Username</span>
                <input
                  id="register-username"
                  className="uni-input"
                  name="username"
                  type="text"
                  autoComplete="username"
                  inputMode="text"
                  minLength="3"
                  maxLength="32"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck="false"
                  value={username}
                  onChange={handleUsernameChange}
                  aria-describedby="register-username-help"
                />
              </label>
              <span className="uni-register__help" id="register-username-help">
                3–32 letters, numbers, dots, underscores, or hyphens. We'll convert any uppercase to lowercase. You can't change your username later.
              </span>
              {usernameHintShown && normalizedUsername && (
                <span className="uni-register__hint" id="username-hint" aria-live="polite">
                  Converted to @{normalizedUsername} — usernames are lowercase.
                </span>
              )}{status !== 'ready' && statusMessage && (
                <p
                  className={status === 'available' ? 'uni-register__username-ok' : 'uni-auth__error uni-register__username-status'}
                  role="status"
                  aria-live="polite"
                >
                  {statusMessage}
                </p>
              )}{suggestions.length > 0 && (
                <div className="uni-register__suggestions" role="group" aria-label="Available username suggestions">
                  {suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      className="uni-register__suggestion-button"
                      type="button"
                      onClick={() => applyUsernameSuggestion(suggestion)}
                    >
                      @{suggestion}
                    </button>
                  ))}
                </div>
              )}{suggestedUsername && (
                <div className="uni-register__suggestions" role="group" aria-label="Suggested username">
                  <span className="uni-register__help">Suggested from your display name:</span>
                  <button
                    className="uni-register__suggestion-button"
                    type="button"
                    onClick={() => applyUsernameSuggestion(suggestedUsername)}
                  >
                    @{suggestedUsername}
                  </button>
                </div>
              )}
            </div>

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
            {inviteGateEnabled && (
            <label>
              <span>Invite code <span className="uni-register__help">(required during wave launches)</span></span>
              <input
                className="uni-input"
                name="inviteCode"
                type="text"
                autoComplete="off"
                maxLength="64"
                value={inviteCode}
                onChange={(event) => setInviteCode(event.target.value.toUpperCase())}
                placeholder="e.g. WAVE1-200"
              />
            </label>
            )}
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
                  onChange={handlePasswordChange}
                />
              </span>
              <span className="uni-register__help">Use at least 8 characters.</span>
            </label>
            {passwordStrength && (
              <div className="password-meter" aria-live="polite">
                <div className={`meter-fill ${passwordStrength}`} />
                <span className="meter-label">{passwordStrength}</span>
              </div>
            )}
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
            disabled={isSubmitting || !usernameIsAvailable}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'CREATING ACCOUNT...' : 'CREATE ACCOUNT'}
          </button>
          </>
          )}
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