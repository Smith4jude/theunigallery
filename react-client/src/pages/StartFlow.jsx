import { useState, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import { getErrorMessage, requestJson } from '../lib/api.js'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

// ───── welcome ─────
function Welcome({ onStart }) {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    // auto-advance after 3s or on tap
    const timer = setTimeout(() => setShown(false), 3000)
    return () => clearTimeout(timer)
  }, [])
  const handleStart = () => {
    setShown(false)
    onStart()
  }
  return (
    <main className="uni-screen uni-start-flow" aria-label="Start flow">
      <section className="start-flow__hero">
        <Brand className="start-flow__brand" />
        <h1 className="start-flow__title">Welcome to TheUniGallery</h1>
        <p className="start-flow__subtitle">
          Connect with creators, discover talent, and share your first post.
        </p>
        <button
          className="pill-button start-flow__get-started"
          onClick={handleStart}
          type="button"
        >
          Get Started
        </button>
      </section>
    </main>
  )
}

// ───── role select (reuses WhoAreYou logic in minimal form) ─────
function RoleSelect({ onSelect, onSkip }) {
  const ROLES = [
    { id: 'student', label: 'STUDENT', description: 'Find creators and your photos' },
    { id: 'creator', label: 'DIGITAL CREATOR', description: 'Get discovered and booked' },
  ]
  const [role, setRole] = useState('')
  return (
    <main className="uni-screen uni-role-screen" aria-label="Select role">
      <section className="glass-card uni-role__card">
        <Brand />
        <h1>WHO ARE YOU</h1>
        <form
          className="uni-role__form"
          onSubmit={(e) => {
            e.preventDefault()
            onSelect(role)
          }}
        >
          <fieldset className="uni-role__choices">
            <legend className="sr-only">Choose your role</legend>
            {ROLES.map((option) => (
              <label
                key={option.id}
                className={`uni-role__choice${role === option.id ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  name="role"
                  value={option.id}
                  checked={role === option.id}
                  onChange={() => setRole(option.id)}
                />
                <span className="uni-role__art" aria-hidden="true">{option.icon}</span>
                <span className="uni-role__label">{option.label}</span>
                <span className="uni-role__blurb">{option.description}</span>
                {role === option.id && <span className="uni-role__check" aria-label="Selected">✓</span>}
              </label>
            ))}
          </fieldset>
          <p className="uni-auth__error" role="alert" aria-live="polite"></p>
          <button
            className="pill-button"
            type="submit"
            disabled={!role}
          >
            {role ? 'CONTINUE' : 'NEXT'}
          </button>
          <button
            className="pill-button start-flow__skip"
            onClick={() => onSkip()}
            type="button"
          >
            Skip for now
          </button>
        </form>
      </section>
    </main>
  )
}

// ───── first post (minimal canvas) ─────
function FirstPostMinimal({ onComplete }) {
  const navigate = useNavigate()
  const { user } = useAuth?.() || {}
  return (
    <main className="first-post first-post--camera" aria-label="First post">
      <Brand />
      <header className="first-post__header">
        <div className="first-post__top-row">
          <h1>FIRST POST</h1>
          <button className="first-post__skip" onClick={onSkip} type="button">
            Skip for now
          </button>
        </div>
        <p className="first-post__subtitle">
          Share your first photo so people can find you.
        </p>
      </header>
      <p className="first-post__empty">Capture or upload a photo to get started.</p>
      <footer className="first-post__camera-actions">
        <button
          className="first-post__gallery"
          onClick={() => navigate('/gallery', { replace: true })}
          type="button"
        >
          Choose from gallery
        </button>
        <button
          className="first-post__post"
          disabled={!user?.emailVerified}
          type="button"
        >
          Verify email to post
        </button>
      </footer>
    </main>
  )
}

// ───── start flow ─────
export default function StartFlow() {
  const navigate = useNavigate()
  const location = useLocation()
  const [step, setStep] = useState('welcome') // welcome | role | first-post | done
  const [user, setUser] = useState(null)

  // bootstrap: if already logged in, skip to role
  useEffect(() => {
    // simple check: if user exists in local/global, advance
    // (in a real app this would check auth context; here we just peek at location state)
    const check = async () => {
      try {
        const r = await requestJson(`${API_BASE}/api/public-config`, { credentials: 'include' })
        if (r?.ok) setUser(r.user)
      } catch {}
    }
    check()
  }, [])

  // step navigation with CSS-driven transitions
  const next = () => {
    setStep(s => {
      if (s === 'welcome') return 'role'
      if (s === 'role') return 'first-post'
      if (s === 'first-post') return 'done'
      return 'done'
    })
  }
  const back = () => {
    setStep(s => {
      if (s === 'role') return 'welcome'
      if (s === 'first-post') return 'role'
      return 'welcome'
    })
  }
  const complete = () => navigate('/home', { replace: true })

  return (
    <main className="uni-screen uni-start-flow">
      {/* step content with cross-fade transition */}
      <section
        className="start-flow__stage"
        aria-hidden={step !== 'welcome'}
        style={{
          transition: 'opacity 400ms ease-out',
          opacity: step === 'welcome' ? 1 : 0,
        }}
      >
        {step === 'welcome' && <Welcome onStart={next} />}
      </section>

      <section
        className="start-flow__stage"
        aria-hidden={step !== 'role'}
        style={{
          transition: 'opacity 400ms ease-out',
          opacity: step === 'role' ? 1 : 0,
        }}
      >
        {step === 'role' && (
          <RoleSelect onSelect={(r) => {
            // save role then advance
            setStep('first-post')
          }} onSkip={back} />
        )}
      </section>

      <section
        className="start-flow__stage"
        aria-hidden={step !== 'first-post'}
        style={{
          transition: 'opacity 400ms ease-out',
          opacity: step === 'first-post' ? 1 : 0,
        }}
      >
        {step === 'first-post' && (
          <FirstPostMinimal onComplete={complete} onSkip={back} />
        )}
      </section>

      {/* done overlay (runs after first post) */}
      {step === 'done' && (
        <section
          className="start-flow__completed"
          aria-hidden="true"
          style={{
            transition: 'opacity 400ms ease-out',
            opacity: 1,
          }}
        >
          <h1>All set!</h1>
          <p>Your first post is live. Explore creators, join the community, and keep sharing.</p>
          <button className="pill-button" onClick={complete} type="button">
            Continue to Home
          </button>
        </section>
      )}
    </main>
  )
}