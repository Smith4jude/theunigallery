import { useState } from 'react'
import { Link } from 'react-router-dom'
import Brand from './components/Brand.jsx'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

function Register() {
  const [role, setRole] = useState('client')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')

    const formData = new FormData(event.currentTarget)
    const username = String(formData.get('username') ?? '').trim()
    const password = String(formData.get('password') ?? '')
    const confirmPassword = String(formData.get('confirmPassword') ?? '')

    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
      setError('Username must be 3–32 lowercase letters, numbers, dots, underscores, or hyphens.')
      return
    }
    if (password.length < 8 || password.length > 128) {
      setError('Password must be between 8 and 128 characters.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE}/register`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          role,
          spot: String(formData.get('spot') ?? '').trim(),
          phone: String(formData.get('phone') ?? '').trim(),
        }),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not create your account.')
      }

      const target = typeof data.redirect === 'string' &&
        data.redirect.startsWith('/') &&
        !data.redirect.startsWith('//') &&
        !data.redirect.includes('\\')
        ? data.redirect
        : '/home'
      window.location.assign(target)
    } catch (submitError) {
      setError(submitError instanceof TypeError
        ? 'Cannot reach the server. Check your connection.'
        : submitError.message)
      setIsSubmitting(false)
    }
  }

  return (
    <main className="uni-screen uni-auth uni-register">
      <section className="glass-card uni-auth__card uni-register__card">
        <Brand />
        <form className="uni-register__form" onSubmit={handleSubmit}>
          <h1>CREATE YOUR ACCOUNT</h1>
          <p className="uni-register__intro">Join TheUniGallery.</p>

          <label>
            <span>Username</span>
            <input
              className="uni-input"
              name="username"
              type="text"
              autoComplete="username"
              minLength="3"
              maxLength="32"
              required
            />
            <span className="uni-register__help">3–32 lowercase letters, numbers, dots, underscores, or hyphens.</span>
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
            <span className="uni-register__help">Use at least 8 characters.</span>
          </label>

          <label>
            <span>Confirm password</span>
            <span className="uni-register__password">
              <input
                className="uni-input"
                name="confirmPassword"
                type={showConfirmPassword ? 'text' : 'password'}
                autoComplete="new-password"
                minLength="8"
                maxLength="128"
                required
              />
              <button
                className="uni-auth__password-toggle"
                type="button"
                onClick={() => setShowConfirmPassword((visible) => !visible)}
                aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                aria-pressed={showConfirmPassword}
              >
                {showConfirmPassword ? 'HIDE' : 'SHOW'}
              </button>
            </span>
          </label>

          <fieldset className="uni-register__roles">
            <legend>Choose your role</legend>
            <div className="uni-register__role-options">
              <label className={role === 'photographer' ? 'uni-register__role is-selected' : 'uni-register__role'}>
                <input
                  type="radio"
                  name="role"
                  value="photographer"
                  checked={role === 'photographer'}
                  onChange={() => setRole('photographer')}
                />
                <span className="uni-register__role-copy">
                  <span aria-hidden="true">📸</span>
                  <strong>DIGITAL CREATOR</strong>
                </span>
              </label>
              <label className={role === 'client' ? 'uni-register__role is-selected' : 'uni-register__role'}>
                <input
                  type="radio"
                  name="role"
                  value="client"
                  checked={role === 'client'}
                  onChange={() => setRole('client')}
                />
                <span className="uni-register__role-copy">
                  <span aria-hidden="true">🎓</span>
                  <strong>STUDENT</strong>
                </span>
              </label>
            </div>
          </fieldset>

          <label hidden={role !== 'photographer'}>
            <span>Creator or studio name</span>
            <input
              className="uni-input"
              name="spot"
              type="text"
              maxLength="120"
              autoComplete="organization"
              placeholder="e.g. Campus Lens Crew"
            />
          </label>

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

          <p className="uni-auth__error" role="alert" aria-live="polite">{error}</p>
          <button
            className="pill-button"
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'CREATING ACCOUNT...' : 'CREATE ACCOUNT'}
          </button>
        </form>
        <Link className="uni-register__login" to="/login">
          Already have an account? <span>Log in</span>
        </Link>
      </section>
    </main>
  )
}

export default Register
