import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import './Settings.css'

export default function PrivacyAcceptance() {
  const navigate = useNavigate()
  const { refreshSession } = useAuth()
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await requestJson('/api/legal/accept', {
        method: 'POST',
        body: JSON.stringify({ accepted: true }),
      })
      const session = await refreshSession()
      if (!session.authenticated) {
        throw new Error('Your session could not be verified. Please log in again.')
      }
      navigate(result.redirect, { replace: true })
    } catch (submitError) {
      setError(getErrorMessage(submitError, 'Could not save your acceptance.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="settings-screen privacy-screen">
      <div className="settings-shell">
        <header className="settings-header">
          <div>
            <p className="settings-header__eyebrow">THEUNIGALLERY</p>
            <h1>Terms and Privacy Policy update</h1>
          </div>
        </header>
        <section className="settings-card privacy-placeholder" aria-labelledby="privacy-acceptance-title">
          <h2 id="privacy-acceptance-title">Review and accept to continue</h2>
          <p>
            Review the current{' '}
            <Link to="/terms-of-service">Terms of Service</Link> and{' '}
            <Link to="/privacy-policy">Privacy Policy</Link> before continuing.
          </p>
          <form onSubmit={submit}>
            <label className="privacy-acceptance-check">
              <input
                checked={accepted}
                onChange={(event) => setAccepted(event.target.checked)}
                type="checkbox"
              />
              I accept the current Terms of Service and Privacy Policy.
            </label>
            {error && <p role="alert">{error}</p>}
            <button
              className="settings-pill"
              disabled={!accepted || busy}
              type="submit"
            >
              {busy ? 'SAVING…' : 'ACCEPT AND CONTINUE'}
            </button>
          </form>
        </section>
      </div>
    </main>
  )
}
