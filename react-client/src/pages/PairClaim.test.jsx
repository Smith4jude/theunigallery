import {
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthContext from '../context/authContext.js'
import PairClaim from './PairClaim.jsx'

const studentUser = {
  username: 'studentb',
  email: 'studentb@example.test',
  emailVerified: true,
  role: 'client',
  activeIdentity: {
    id: 2,
    type: 'personal',
    name: 'Student B',
    username: 'studentb',
  },
}

const creatorSummary = {
  businessName: 'Creator C Studio',
  username: 'creatorc',
  category: 'Portrait',
  photoUrl: null,
}

let mockFetch

function renderPair(path) {
  return render(
    <AuthContext.Provider
      value={{
        user: studentUser,
        loading: false,
        logout: vi.fn(),
        refreshSession: vi.fn(async () => ({ authenticated: true })),
      }}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/pair" element={<PairClaim />} />
          <Route path="/pair/:token" element={<PairClaim />} />
          <Route path="/connected/:pairingId" element={<PairClaim mode="byId" />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

beforeEach(() => {
  mockFetch = vi.fn(async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      const target = String(url)
      if (target.includes('/preview')) {
        return {
          status: 'waiting',
          pairingId: 7,
          expiresAt: Date.now() + 60 * 60 * 1000,
          claimedByMe: false,
          creator: creatorSummary,
        }
      }
      if (target.includes('/api/pair/claim')) {
        return { ok: true, alreadyClaimed: false, pairingId: 7, creator: creatorSummary }
      }
      if (target.includes('/photos')) {
        return {
          creator: creatorSummary,
          posts: [{
            id: 1,
            caption: 'Session shot',
            preset: '',
            createdAt: '2026-12-14T10:00:00.000Z',
            photoUrl: '/api/posts/1/photo',
          }],
        }
      }
      return {}
    },
  }))
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('PairClaim', () => {
  it('shows the creator from a QR link and connects, then shows shared photos', async () => {
    renderPair('/pair/test-token')

    expect(await screen.findByText('Creator C Studio')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Connect with Creator C Studio/ }))

    expect(await screen.findByAltText('Session shot')).toBeTruthy()
    const claimCall = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/pair/claim'))
    expect(JSON.parse(claimCall[1].body)).toEqual({ token: 'test-token' })
  })

  it('connects with a typed 6-digit code', async () => {
    renderPair('/pair')

    fireEvent.change(screen.getByLabelText(/pairing code/i), {
      target: { value: '654321' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    expect(await screen.findByAltText('Session shot')).toBeTruthy()
    const claimCall = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/pair/claim'))
    expect(JSON.parse(claimCall[1].body)).toEqual({ code: '654321' })
  })

  it('shows shared photos directly on the connected route', async () => {
    renderPair('/connected/9')

    expect(await screen.findByAltText('Session shot')).toBeTruthy()
    expect(screen.getByText(/You're connected/)).toBeTruthy()
  })
})
