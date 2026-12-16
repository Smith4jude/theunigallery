import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, Link, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthContext from '../context/authContext.js'
import TermsOfService from './TermsOfService.jsx'
import PrivacyPolicy from './PrivacyPolicy.jsx'

function LocationProbe() {
  const { pathname } = useLocation()
  return <p data-testid="pathname">{pathname}</p>
}

function StartPage({ to, label }) {
  return <Link to={to}>{label}</Link>
}

function renderAt(initialEntry, { user = null } = {}) {
  return render(
    <AuthContext.Provider value={{ user, loading: false, sessionError: '', refreshSession: vi.fn() }}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <Routes>
          <Route path="/register" element={<StartPage to="/terms-of-service" label="Terms of Service" />} />
          <Route path="/settings" element={<StartPage to="/terms-of-service" label="Terms of Service" />} />
          <Route path="/terms-of-service" element={<TermsOfService />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ supportEmail: 'support@example.test' }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('legal pages back navigation', () => {
  it('returns to the registration page when Terms was opened from it', () => {
    renderAt('/register')
    fireEvent.click(screen.getByRole('link', { name: 'Terms of Service' }))
    expect(screen.getByTestId('pathname').textContent).toBe('/terms-of-service')
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    expect(screen.getByTestId('pathname').textContent).toBe('/register')
  })

  it('returns anonymous readers who opened a legal page directly to register', () => {
    renderAt('/privacy-policy')
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    expect(screen.getByTestId('pathname').textContent).toBe('/register')
  })

  it('sends signed-in readers opening a legal page directly to Settings', () => {
    renderAt('/terms-of-service', { user: { username: 'studentb', role: 'client' } })
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    expect(screen.getByTestId('pathname').textContent).toBe('/settings')
  })

  it('returns to Settings when signed-in readers opened Terms from Settings', () => {
    renderAt('/settings', { user: { username: 'studentb', role: 'client' } })
    fireEvent.click(screen.getByRole('link', { name: 'Terms of Service' }))
    expect(screen.getByTestId('pathname').textContent).toBe('/terms-of-service')
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    expect(screen.getByTestId('pathname').textContent).toBe('/settings')
  })
})
