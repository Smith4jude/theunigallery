import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import CreatorProfileForm from '../components/CreatorProfileForm.jsx'
import EmailVerificationNotice from '../components/EmailVerificationNotice.jsx'
import { useAuth } from '../context/useAuth.js'
import './CreatorSetup.css'

export default function CreatorSetup() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, refreshSession } = useAuth()
  const [error, setError] = useState('')

  function goBack() {
    // Opened from the profile panel on Home: return there with the panel open.
    if (location.state?.from === '/home') {
      navigate('/home', { state: { openProfile: true } })
      return
    }
    // Opened from Settings, or right after choosing the Creator role at
    // sign-up: Settings is the safe place to continue from.
    navigate('/settings')
  }

  async function handleSaved() {
    const session = await refreshSession()
    if (!session.authenticated || session.user?.activeIdentity?.type !== 'creator') {
      setError('Your profile was saved, but the active Creator identity could not be refreshed.')
      return
    }
    navigate('/home', { replace: true })
  }

  return (
    <main className="creator-setup">
      <section className="glass-card creator-setup__card">
        <button
          aria-label="Go back"
          className="creator-setup__back"
          onClick={goBack}
          type="button"
        >
          {'‹ Back'}
        </button>
        <Brand />
        {!user?.emailVerified ? (
          <>
            <h1>Verify your email first</h1>
            <EmailVerificationNotice email={user?.email} />
          </>
        ) : (
          <CreatorProfileForm
            profile={user?.creatorProfile}
            emailVerified={user?.emailVerified === true}
            onSaved={() => void handleSaved()}
          />
        )}
        {error && <p className="creator-form__error" role="alert">{error}</p>}
      </section>
    </main>
  )
}
