import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import { useAuth } from '../context/useAuth.js'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

export default function VerifyEmail() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, loading, refreshSession } = useAuth()
  const [code, setCode] = useState('')
  const [changedEmail, setChangedEmail] = useState('')
  const [emailDraft, setEmailDraft] = useState(
    user?.email || location.state?.registrationEmail || '',
  )
  const [pendingEmail, setPendingEmail] = useState(
    location.state?.registrationEmail || '',
  )
  const [pendingRegistration, setPendingRegistration] = useState(
    location.state?.pendingRegistration === true,
  )
  const [pendingStatus, setPendingStatus] = useState('checking')
  const [pendingLoadError, setPendingLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(
    location.state?.verificationEmailMessage || '',
  )
  const [isChangeEmailOpen, setIsChangeEmailOpen] = useState(false)
  const [cooldownSeconds, setCooldownSeconds] = useState(
    Number(location.state?.resendCooldownSeconds) || 0,
  )
  const [isVerifying, setIsVerifying] = useState(false)
  const [isResending, setIsResending] = useState(false)
  const [isUpdatingEmail, setIsUpdatingEmail] = useState(false)

  const emailAddress = changedEmail || user?.email || pendingEmail

  useEffect(() => {
    if (loading || user) return undefined

    let active = true
    fetch(`${API_BASE}/api/registration/pending`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
      .then(async (response) => {
        const data = await response.json().catch(() => null)
        if (!response.ok || !data?.ok) {
          throw new Error(data?.error || 'Your registration has expired.')
        }
        if (active) {
          setPendingRegistration(true)
          setPendingEmail(data.email)
          setEmailDraft((current) => current || data.email)
          setPendingStatus('ready')
        }
      })
      .catch((loadError) => {
        if (active) {
          if (loadError instanceof TypeError) {
            setPendingLoadError('Cannot reach the server. Check your connection.')
            setPendingStatus('error')
          } else {
            setPendingStatus('expired')
          }
        }
      })
    return () => { active = false }
  }, [loading, user])

  useEffect(() => {
    if (cooldownSeconds <= 0) return undefined
    const timer = window.setTimeout(
      () => setCooldownSeconds((seconds) => Math.max(0, seconds - 1)),
      1000,
    )
    return () => window.clearTimeout(timer)
  }, [cooldownSeconds])

  if (loading || (!user && pendingStatus === 'checking')) {
    return <main className="uni-screen"><p className="status-text">Loading...</p></main>
  }
  if (!user && pendingStatus === 'expired') {
    return <Navigate to="/register" replace state={{ registrationExpired: true }} />
  }
  if (!user && pendingStatus === 'error') {
    return (
      <main className="uni-screen uni-auth uni-auth-flow">
        <section className="glass-card uni-auth__card">
          <Brand />
          <p className="uni-auth__error" role="alert">{pendingLoadError}</p>
          <Link className="pill-button" to="/register">START AGAIN</Link>
        </section>
      </main>
    )
  }
  if (user?.needsEmail) return <Navigate to="/add-email" replace />
  if (user?.emailVerified) {
    return <Navigate to={user.role ? '/home' : '/who-are-you'} replace />
  }

  async function handleVerify(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your email.')
      return
    }

    setIsVerifying(true)
    try {
      const response = await fetch(`${API_BASE}/api/email-verification/verify`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not verify your email.')
      }

      const session = await refreshSession()
      if (!session.authenticated || !session.user?.emailVerified) {
        throw new Error('Your email was verified, but your session could not be refreshed.')
      }
      navigate(session.user.role ? '/home' : '/who-are-you', { replace: true })
    } catch (verifyError) {
      setError(verifyError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : verifyError instanceof Error
          ? verifyError.message
          : 'Could not verify your email.')
    } finally {
      setIsVerifying(false)
    }
  }

  async function handleResend() {
    setError('')
    setNotice('')
    setIsResending(true)
    try {
      const response = await fetch(`${API_BASE}/api/email-verification/resend`, {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        if (Number.isInteger(data?.retryAfterSeconds)) {
          setCooldownSeconds(data.retryAfterSeconds)
        }
        throw new Error(data?.error || 'Could not resend the verification code.')
      }
      setCooldownSeconds(Number(data.cooldownSeconds) || 0)
      setNotice(data.message || 'A new verification code was sent.')
    } catch (resendError) {
      setError(resendError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : resendError instanceof Error
          ? resendError.message
          : 'Could not resend the verification code.')
    } finally {
      setIsResending(false)
    }
  }

  async function handleChangeEmail() {
    setError('')
    setNotice('')
    const nextEmail = emailDraft.trim().toLowerCase()
    if (nextEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      setError('Enter a valid email address.')
      return
    }
    if (nextEmail === emailAddress.toLowerCase()) {
      setError('Enter a different email address.')
      return
    }

    setIsUpdatingEmail(true)
    try {
      const response = await fetch(
        `${API_BASE}${pendingRegistration ? '/api/registration/email' : '/api/account/email'}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: nextEmail }),
        },
      )
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        if (Number.isInteger(data?.retryAfterSeconds)) {
          setCooldownSeconds(data.retryAfterSeconds)
        }
        throw new Error(data?.error || 'Could not change your email address.')
      }

      setChangedEmail(nextEmail)
      setEmailDraft(nextEmail)
      setCode('')
      setIsChangeEmailOpen(false)
      setCooldownSeconds(Number(data.resendCooldownSeconds) || 0)
      setPendingEmail(nextEmail)
      setNotice(data.message ||
        data.verificationEmailMessage ||
        'If this address can be used, check your inbox for next steps.')
      if (!pendingRegistration) await refreshSession()
    } catch (changeError) {
      setError(changeError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : changeError instanceof Error
          ? changeError.message
          : 'Could not change your email address.')
    } finally {
      setIsUpdatingEmail(false)
    }
  }

  function continueToApp() {
    navigate(pendingRegistration ? '/' : '/home', { replace: true })
  }

  return (
    <main className="uni-screen uni-auth uni-auth-flow">
      <section className="glass-card uni-auth__card">
        <Brand />
        <form className="uni-auth__form" onSubmit={handleVerify} noValidate>
          <h1>VERIFY YOUR EMAIL</h1>
          <p className="uni-auth-flow__copy">
            Enter the 6-digit code if you received one at <strong>{emailAddress}</strong>.
          </p>
          <button
            className="uni-auth-flow__back"
            type="button"
            aria-expanded={isChangeEmailOpen}
            aria-controls="verify-email-change"
            onClick={() => {
              setError('')
              setNotice('')
              setEmailDraft(emailAddress)
              setIsChangeEmailOpen((open) => !open)
            }}
            disabled={isVerifying || isResending || isUpdatingEmail}
          >
            Change email
          </button>
          {isChangeEmailOpen && (
            <div className="uni-auth-flow__email-change" id="verify-email-change">
              <label htmlFor="verify-email-address">
                <span>New email address</span>
                <input
                  className="uni-input"
                  id="verify-email-address"
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  value={emailDraft}
                  onChange={(event) => setEmailDraft(event.target.value)}
                  required
                />
              </label>
              <button
                className="pill-button"
                type="button"
                onClick={() => void handleChangeEmail()}
                disabled={isUpdatingEmail || isVerifying || isResending}
                aria-busy={isUpdatingEmail}
              >
                {isUpdatingEmail ? 'UPDATING...' : 'UPDATE EMAIL'}
              </button>
            </div>
          )}
          <label>
            <span>Verification code</span>
            <input
              className="uni-input uni-verify-email__code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              required
            />
          </label>
          <p className="uni-auth__error" role="alert" aria-live="polite">{error}</p>
          <p className="uni-auth__notice" role="status" aria-live="polite">{notice}</p>
          <button
            className="pill-button"
            type="submit"
            disabled={isVerifying || code.length !== 6}
            aria-busy={isVerifying}
          >
            {isVerifying ? 'VERIFYING...' : 'VERIFY'}
          </button>
          <button
            className="uni-auth-flow__back"
            type="button"
            onClick={() => void handleResend()}
            disabled={isResending || cooldownSeconds > 0}
            aria-busy={isResending}
          >
            {isResending
              ? 'SENDING...'
              : cooldownSeconds > 0
                ? `RESEND CODE (${cooldownSeconds}s)`
                : 'RESEND CODE'}
          </button>
          <button
            className="uni-auth-flow__back"
            type="button"
            onClick={continueToApp}
            disabled={isVerifying || isResending || isUpdatingEmail}
          >
            Skip for now
          </button>
        </form>
      </section>
    </main>
  )
}
