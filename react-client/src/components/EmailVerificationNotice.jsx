import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getErrorMessage, requestJson } from '../lib/api.js'

export default function EmailVerificationNotice({ email }) {
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  useEffect(() => {
    if (cooldown <= 0) return undefined
    const timer = window.setTimeout(
      () => setCooldown((seconds) => Math.max(0, seconds - 1)),
      1000,
    )
    return () => window.clearTimeout(timer)
  }, [cooldown])

  async function resendCode() {
    setNotice('')
    setError('')
    setIsSending(true)
    try {
      const data = await requestJson('/api/email-verification/resend', {
        method: 'POST',
      })
      setCooldown(Number(data.cooldownSeconds) || 60)
      setNotice('A verification code was sent. Check your inbox.')
    } catch (requestError) {
      if (requestError.retryAfterSeconds) setCooldown(requestError.retryAfterSeconds)
      setError(getErrorMessage(requestError, 'Could not resend the verification code.'))
    } finally {
      setIsSending(false)
    }
  }

  return (
    <aside className="verification-notice" aria-label="Email verification required">
      <p className="verification-notice__title">
        {email
          ? 'Verify your email to use this feature'
          : 'Add an email address to verify your account'}
      </p>
      {email && <p className="verification-notice__email">{email}</p>}
      <div className="verification-notice__actions">
        {email ? (
          <>
            <Link className="verification-notice__link" to="/verify-email">ENTER CODE</Link>
            <button
              className="verification-notice__button"
              type="button"
              onClick={() => void resendCode()}
              disabled={isSending || cooldown > 0}
              aria-busy={isSending}
            >
              {isSending
                ? 'SENDING…'
                : cooldown > 0
                  ? `RESEND IN ${cooldown}s`
                  : 'RESEND CODE'}
            </button>
          </>
        ) : (
          <Link className="verification-notice__link" to="/add-email">ADD EMAIL</Link>
        )}
      </div>
      {notice && <p className="verification-notice__status" role="status">{notice}</p>}
      {error && <p className="verification-notice__error" role="alert">{error}</p>}
    </aside>
  )
}
