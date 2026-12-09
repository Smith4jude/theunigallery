import { useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'

export default function SettingsComingSoon() {
  const navigate = useNavigate()

  return (
    <main className="uni-screen uni-settings-placeholder">
      <section className="glass-card uni-settings-placeholder__card">
        <Brand />
        <h1>SETTINGS</h1>
        <p>Settings are coming soon.</p>
        <button
          className="pill-button uni-settings-placeholder__back"
          type="button"
          aria-label="Back to profile"
          onClick={() => navigate('/home', { replace: true, state: { openProfile: true } })}
        >
          BACK
        </button>
      </section>
    </main>
  )
}
