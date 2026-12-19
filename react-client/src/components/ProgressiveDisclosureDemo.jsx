// Progressive Disclosure Demo for Register
// Drop this into your component tree to see the concept in action.
// No backend changes needed.

import React, { useState } from 'react'

// Simulate the three sections of a progressive register form
export default function ProgressiveDisclosureDemo() {
  const [step, setStep] = useState(1) // 1 = About You, 2 = Sign In, 3 = Consent

  // Simulate validation – in real code, you'd check each field
  const canContinue = step < 3 // always allow last step for demo

  return (
    <form>
      {/* --- SECTION 1: About You --- */}
      <section className="section section--visible" id="section-1">
        <h2>About You</h2>
        <label>
          Display Name
          <input
            type="text"
            placeholder="e.g. Alex Rivera"
            required
          />
        </label>
        <label>
          Username
          <input
            type="text"
            placeholder="e.g. alex_rivera"
            required
          />
        </label>
        <button
          onClick={() => setStep(2)}
          disabled={!canContinue}
          className="next-btn"
        >
          Next →
        </button>
      </section>

      {/* --- SECTION 2: Sign In Details --- */}
      <section
        className="section"
        id="section-2"
        style={{ display: step >= 2 ? 'block' : 'none' }}
      >
        <h2>Sign In Details</h2>
        <label>
          Email
          <input type="email" placeholder="alex@unigallery.edu" required />
        </label>
        <label>
          Password
          <input
            type="password"
            placeholder="••••••••"
            minLength={8}
            required
          />
        </label>
        <p className="hint">Password: 8–128 characters, no special-character requirement</p>
        <button
          onClick={() => setStep(3)}
          disabled={!canContinue}
          className="next-btn"
        >
          Next →
        </button>
      </section>

      {/* --- SECTION 3: Consent --- */}
      <section
        className="section"
        id="section-3"
        style={{ display: step >= 3 ? 'block' : 'none' }}
      >
        <h2>Let Us Know Your Vibe</h2>
        <label>
          <input
            type="radio"
            name="vibe"
            value="student"
            required
          /> Student – see classmates, campus events
        </label>
        <label>
          <input
            type="radio"
            name="vibe"
            value="creator"
            required
          /> Creator – get booked, set rates
        </label>
        <button type="submit" disabled={!canContinue} className="submit-btn">
          Create Account
        </button>
      </section>
    </form>
  )
}