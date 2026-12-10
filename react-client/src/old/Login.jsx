import { useState } from 'react'

function Login() {
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setIsSubmitting(true)

    const formData = new FormData(event.currentTarget)

    try {
      const response = await fetch('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: formData.get('username'),
          password: formData.get('password'),
          remember: formData.get('remember') === 'on',
        }),
      })
      const data = await response.json()
      if (!response.ok || !data.ok) {
        throw new Error(data.error || 'Could not log in.')
      }
      window.location.assign(data.redirect)
    } catch (submitError) {
      setError(submitError.message)
      setIsSubmitting(false)
    }
  }

  return (
    <div className="auth-page">
      <main className="auth-card">
        <a className="brand auth-brand" href="/" aria-label="TheUniGallery home">
          <span className="brand__mark" aria-hidden="true">📸</span>
          <span className="brand__text">
            <span className="brand__name">TheUniGallery</span>
            <span className="brand__sub">Campus Social Network</span>
          </span>
        </a>
        <div className="page-head">
          <h1>Welcome back</h1>
          <p className="page-head__lead">Log in to continue to your TheUniGallery account.</p>
        </div>
        <form className="auth-form" onSubmit={handleSubmit}>
          <label className="field">
            <span className="field__label">Username</span>
            <input
              className="input"
              name="username"
              type="text"
              autoComplete="username"
              minLength="3"
              maxLength="32"
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Password</span>
            <input
              className="input"
              name="password"
              type="password"
              autoComplete="current-password"
              maxLength="128"
              required
            />
          </label>
          <label className="auth-check">
            <input name="remember" type="checkbox" />
            <span>Remember me for 30 days</span>
          </label>
          <div className="auth-error" role="alert" aria-live="polite">{error}</div>
          <button
            className="btn btn--primary btn--block"
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting
              ? <><span className="spinner" aria-hidden="true" /><span>Signing in…</span></>
              : 'Log in'}
          </button>
        </form>
        <p className="auth-footer">New to TheUniGallery? <a href="/register">Create account →</a></p>
      </main>
    </div>
  )
}

export default Login
