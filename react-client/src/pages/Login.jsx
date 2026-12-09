import { useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import SessionError from '../components/SessionError.jsx'
import SocialIcon from '../components/SocialIcon.jsx'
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

export default function Login() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { login, user, loading, sessionError, refreshSession } = useAuth()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(() =>
    searchParams.get('password-updated') === '1' ? 'Password updated. Log in.' : '')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)

  if (loading) return <main className="uni-screen"><p className="status-text">Loading...</p></main>
  if (user) {
    if (!user.ageConfirmed) return <Navigate to="/confirm-age" replace />
    const target = user.role
      ? '/home'
      : user.emailVerified
        ? '/who-are-you'
        : user.email
          ? '/verify-email'
          : '/home'
    return <Navigate to={target} replace />
  }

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

  return (
    <main className="uni-screen uni-auth">
      <section className="glass-card uni-auth__card">
        <Brand />
        <img
          src="/illustrations/login-illustration-animated.svg"
          alt=""
          className="login-art"
          loading="eager"
          width="380"
          height="320"
        />
        <form className="uni-auth__form" onSubmit={handleSubmit}>
          <h1>LOGIN</h1>
          {sessionError && <SessionError message={sessionError} onRetry={refreshSession} />}
          <label>
            <span>USERNAME OR EMAIL</span>
            <input
              className="uni-input"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              minLength={3}
              maxLength={254}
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
            <Link className="uni-auth__forgot" to="/forgot-password">
              Forgot password?
            </Link>
          </div>
          <p className="uni-auth__error" role="alert">{sessionError ? '' : error}</p>
          <p className="uni-auth__notice" role="status">{notice}</p>
          <button className="pill-button" type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? 'SIGNING IN...' : 'LOGIN'}
          </button>
        </form>
        <Link className="uni-auth__register" to="/register">
          NOT HERE? <span>REGISTER</span>
        </Link>
        <div className="uni-auth__social uni-auth__social--login" role="group" aria-label="Social sign-in providers">
          <button type="button" aria-label="Google sign-in, coming soon" aria-disabled="true" disabled>
            <span className="uni-auth__social-icon"><SocialIcon provider="google" /></span>
            <span className="uni-auth__social-label">GOOGLE</span>
            <span className="uni-auth__social-coming-soon">Coming soon</span>
          </button>
          <button type="button" aria-label="Apple sign-in, coming soon" aria-disabled="true" disabled>
            <span className="uni-auth__social-icon"><SocialIcon provider="apple" /></span>
            <span className="uni-auth__social-label">APPLE ID</span>
            <span className="uni-auth__social-coming-soon">Coming soon</span>
          </button>
          <button type="button" aria-label="Facebook sign-in, coming soon" aria-disabled="true" disabled>
            <span className="uni-auth__social-icon"><SocialIcon provider="facebook" /></span>
            <span className="uni-auth__social-label">FACEBOOK</span>
            <span className="uni-auth__social-coming-soon">Coming soon</span>
          </button>
        </div>
      </section>
    </main>
  )
}
