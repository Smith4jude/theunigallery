import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import './Settings.css'

export default function PrivacyPolicy() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const [supportEmail, setSupportEmail] = useState('')
  const [supportError, setSupportError] = useState('')

  // Return to wherever the reader came from (register, onboarding, settings,
  // acceptance prompt, or the Terms page). Only fall back to a fixed page when
  // this document was opened directly with no in-app history.
  function goBack() {
    if (location.key !== 'default') {
      navigate(-1)
      return
    }
    navigate(user ? '/settings' : '/register', { replace: true })
  }

  useEffect(() => {
    let active = true
    requestJson('/api/public-config')
      .then((settings) => {
        if (!active) return
        const email = typeof settings?.supportEmail === 'string'
          ? settings.supportEmail.trim()
          : ''
        if (!email.includes('@') ||
            email.includes('REPLACE_WITH_')) {
          setSupportError('Support contact is not configured.')
          return
        }
        setSupportEmail(email)
      })
      .catch((error) => {
        if (active) {
          setSupportError(getErrorMessage(error, 'Could not load the support contact.'))
        }
      })
    return () => { active = false }
  }, [])

  return (
    <main className="settings-screen privacy-screen">
      <div className="settings-shell">
        <header className="settings-header">
          <button
            aria-label="Go back"
            className="settings-header__back settings-header__back--label"
            onClick={goBack}
            type="button"
          >
            {'‹ Back'}
          </button>
          <div>
            <p className="settings-header__eyebrow">THEUNIGALLERY</p>
            <h1>PRIVACY POLICY</h1>
          </div>
        </header>

        <section className="settings-card privacy-placeholder" aria-label="Privacy Policy">
          {supportEmail ? (
            <p>
              Our full Privacy Policy is being finalised. Contact support at{' '}
              <a
                className="privacy-placeholder__contact"
                href={`mailto:${supportEmail}`}
              >
                {supportEmail}
              </a>{' '}
              with any privacy question or to delete your data.
            </p>
          ) : supportError ? (
            <p role="alert">{supportError}</p>
          ) : (
            <p role="status">Loading support contact…</p>
          )}
        </section>
      </div>
    </main>
  )
}
