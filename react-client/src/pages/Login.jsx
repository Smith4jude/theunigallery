import { useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import SessionError from '../components/SessionError.jsx'
import { useAuth } from '../context/useAuth.js'

function safeRedirectPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return '/'
  }

  try {
    const target = new URL(value, window.location.origin)
    if (target.origin !== window.location.origin) return '/'
    return `${target.pathname}${target.search}${target.hash}`
  } catch {
    return '/'
  }
}

function SocialIcon({ provider }) {
  if (provider === 'google') {
    return (
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z" />
        <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4 1.9-6.9 1.9-5.3 0-9.8-3.6-11.4-8.4H5.8v5.3A20 20 0 0 0 24 44Z" />
        <path fill="#FBBC05" d="M12.6 27.5a12 12 0 0 1 0-7v-5.3H5.8a20 20 0 0 0 0 17.6l6.8-5.3Z" />
        <path fill="#EA4335" d="M24 12.1c3 0 5.7 1 7.8 3.1l5.8-5.8A19.5 19.5 0 0 0 24 4 20 20 0 0 0 5.8 15.2l6.8 5.3c1.6-4.8 6.1-8.4 11.4-8.4Z" />
      </svg>
    )
  }

  if (provider === 'apple') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M16.7 12.8c0-2.1 1.7-3.1 1.8-3.2a4 4 0 0 0-3.2-1.7c-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.8a4.2 4.2 0 0 0-3.6 2.2c-1.5 2.6-.4 6.5 1 8.6.7 1 1.5 2.1 2.6 2.1 1 0 1.4-.7 2.7-.7s1.7.7 2.8.7 1.8-1 2.5-2.1a9.5 9.5 0 0 0 1.1-2.3 3.6 3.6 0 0 1-1.7-3.6ZM14.6 6.5A3.8 3.8 0 0 0 15.5 4a4 4 0 0 0-2.5 1.3 3.7 3.7 0 0 0-1 2.4 3.4 3.4 0 0 0 2.6-1.2Z" />
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M13.5 21v-8h2.7l.4-3.1h-3.1v-2c0-.9.3-1.5 1.6-1.5h1.7V3.6c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.1H7.3V13h2.8v8h3.4Z" />
    </svg>
  )
}

export default function Login() {
  const navigate = useNavigate()
  const { login, user, loading, sessionError, refreshSession } = useAuth()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)

  if (loading) return <main className="uni-screen"><p className="status-text">Loading...</p></main>
  if (user) return <Navigate to="/home" replace />

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    setIsSubmitting(true)
    const formData = new FormData(event.currentTarget)

    try {
      const data = await login(
        String(formData.get('username') ?? '').trim(),
        String(formData.get('password') || ''),
        formData.get('remember') === 'on',
      )
      navigate(safeRedirectPath(data.redirect), { replace: true })
    } catch (submitError) {
      setError(submitError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : submitError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  function comingSoon(provider) {
    setError('')
    setNotice(`${provider} sign-in is coming soon.`)
  }

  return (
    <main className="uni-screen uni-auth">
      <section className="glass-card uni-auth__card">
        <Brand />
        <form className="uni-auth__form" onSubmit={handleSubmit}>
          <h1>Welcome back</h1>
          {sessionError && <SessionError message={sessionError} onRetry={refreshSession} />}
          <label>
            <span>Username</span>
            <input
              className="uni-input"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              minLength={3}
              maxLength={32}
              required
            />
          </label>
          <div className="uni-auth__field">
            <label htmlFor="login-password">Password</label>
            <span className="uni-auth__password">
              <input
                className="uni-input"
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                maxLength={128}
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
          </div>
          <div className="uni-auth__options">
            <label className="uni-auth__remember">
              <input name="remember" type="checkbox" />
              <span>Remember me</span>
            </label>
            <a
              className="uni-auth__forgot"
              href="/forgot-password"
              onClick={(event) => {
                event.preventDefault()
                setError('')
                setNotice('Password reset is not available yet. Please contact support.')
              }}
            >
              Forgot password?
            </a>
          </div>
          <p className="uni-auth__error" role="alert">{sessionError ? '' : error}</p>
          <p className="uni-auth__notice" role="status">{notice}</p>
          <button className="pill-button" type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'SIGNING IN...' : 'LOGIN'}
          </button>
        </form>
        <Link className="uni-auth__register" to="/register">
          Need an account? <span>Register</span>
        </Link>
        <div className="uni-auth__social" role="group" aria-label="Social sign-in providers">
          <button type="button" aria-label="Continue with Google" onClick={() => comingSoon('Google')}>
            <SocialIcon provider="google" />
          </button>
          <button type="button" aria-label="Continue with Apple" onClick={() => comingSoon('Apple')}>
            <SocialIcon provider="apple" />
          </button>
          <button type="button" aria-label="Continue with Facebook" onClick={() => comingSoon('Facebook')}>
            <SocialIcon provider="facebook" />
          </button>
        </div>
      </section>
    </main>
  )
}
