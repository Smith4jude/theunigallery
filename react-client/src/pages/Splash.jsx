import { Navigate, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import SessionError from '../components/SessionError.jsx'
import { useAuth } from '../context/useAuth.js'

export default function Splash() {
  const navigate = useNavigate()
  const { user, loading, sessionError, refreshSession } = useAuth()

  if (loading) return <main className="uni-screen"><p className="status-text">Loading...</p></main>
  if (user) return <Navigate to={user.role ? '/home' : '/who-are-you'} replace />
  if (sessionError) {
    return (
      <main className="uni-screen">
        <section className="glass-card uni-session-card">
          <Brand compact />
          <SessionError message={sessionError} onRetry={refreshSession} />
        </section>
      </main>
    )
  }

  return (
    <main className="uni-screen uni-splash">
      <Brand />
      <div className="uni-splash__preview" aria-hidden="true">
        <img src="/illustrations/login-illustration-animated.svg" alt="" />
      </div>
      <section className="uni-splash__message">
        <h1>Connect With<br />Students Globally</h1>
        <p>EVENT, POLL, DIGITAL CREATOR</p>
        <button className="pill-button" type="button" onClick={() => navigate('/login')}>
          GET STARTED
        </button>
      </section>
    </main>
  )
}
