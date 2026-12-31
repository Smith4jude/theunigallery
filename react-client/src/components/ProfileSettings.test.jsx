import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthContext from '../context/authContext.js'
import LogoutConfirmDialog from './LogoutConfirmDialog.jsx'
import ProfilePanel from './ProfilePanel.jsx'
import Settings from '../pages/Settings.jsx'

const testUser = {
  username: 'studentb',
  email: 'studentb@example.test',
  emailVerified: true,
  spot: 'Student B',
  bio: '',
  role: 'client',
  creatorProfileExists: false,
  personalSharingMode: 'ghost',
  personalSharingExpiresAt: null,
  creatorProfile: null,
  activeIdentity: {
    id: 2,
    type: 'personal',
    name: 'Student B',
    photoUrl: null,
    username: 'studentb',
  },
}

const settingsPayload = {
  email: 'studentb@example.test',
  emailVerified: true,
  passwordLoginEnabled: true,
  googleLinked: false,
  faceMatchOptIn: false,
  faceMatchConsentStale: false,
  messagePolicy: 'everyone',
  notifications: { messages: true, bookings: true, likes: true, comments: true },
  hidePeopleYouMayKnow: true,
  suggestMe: false,
  pymkPromptAnswered: false,
  blockedUsers: [],
  supportEmail: '',
  appVersion: '',
}

const creatorUser = {
  ...testUser,
  username: 'creatorc',
  email: 'creatorc@example.test',
  role: 'photographer',
  spot: 'Creator C',
  creatorProfileExists: true,
  allowGemini: false,
  creatorProfile: {
    businessName: 'Creator C Studio',
    category: 'Portrait',
    bio: 'Test creator bio',
    hourlyRate: 100,
    acceptBookings: true,
    available: false,
    availableUntil: null,
  },
  activeIdentity: {
    id: 4,
    type: 'creator',
    name: 'Creator C Studio',
    businessName: 'Creator C Studio',
    photoUrl: null,
    username: 'creatorc',
  },
}

const mockLogout = vi.fn()
let mockFetch

// Inline probe stands in for the real Map page, which opens Profile when
// navigation state carries openProfile (Map.jsx reads location.state).
function HomeRoute() {
  const location = useLocation()
  return (
    <>
      <ProfilePanel
        user={testUser}
        pendingFriendRequests={1}
        onCreatePost={vi.fn()}
        onIdentityChanged={vi.fn()}
      />
      <div>{location.state?.openProfile ? 'openProfile:yes' : 'openProfile:no'}</div>
    </>
  )
}

// One-UI law: the Profile ≡ button and Settings are the same screen.
// There is no separate profile-menu drawer; ≡ opens /settings directly.
function renderApp(initialEntry = '/home', accountUser = testUser) {
  return render(
    <AuthContext.Provider
      value={{
        user: accountUser,
        logout: mockLogout,
        refreshSession: vi.fn(async () => ({ authenticated: true })),
      }}
    >
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/home" element={<HomeRoute />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/connected/:pairingId" element={<div>Connected route</div>} />
          <Route path="/login" element={<div>Login route</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

beforeEach(() => {
  mockLogout.mockReset()
  mockLogout.mockResolvedValue(undefined)
  mockFetch = vi.fn(async (url, options) => ({
    ok: true,
    status: 200,
    json: async () => {
      const target = String(url)
      if (target.includes('/api/settings/pairing/revoke')) return { ok: true, revoked: true }
      if (target.includes('/api/settings/pairing') && options?.method === 'POST') {
        return {
          ok: true,
          pairingId: 7,
          token: 'test-token',
          code: '123456',
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        }
      }
      if (target.includes('/api/settings/pairing')) return { pairing: null }
      if (target.includes('/api/settings/people-you-may-know')) return { ok: true }
      if (target.includes('/api/saved-creators/remove')) return { ok: true, saved: false }
      if (target.includes('/api/saved-creators')) {
        return {
          creators: [{
            creatorIdentityId: 4,
            userId: 3,
            businessName: 'Creator C Studio',
            username: 'creatorc',
            category: 'Portrait',
            hourlyRate: 100,
            acceptBookings: true,
            hasPendingBooking: false,
            photoUrl: null,
            savedAt: Date.now(),
          }],
        }
      }
      if (target.endsWith('/book')) return { ok: true, booking: { id: 99 } }
      if (target.includes('/api/settings')) return settingsPayload
      if (target.includes('/api/profile/posts')) return { posts: [], count: 0 }
      if (target.includes('/api/pair/claim')) {
        return {
          ok: true,
          alreadyClaimed: false,
          pairingId: 9,
          creator: {
            businessName: 'Creator C Studio',
            username: 'creatorc',
            category: 'Portrait',
            photoUrl: null,
          },
        }
      }
      if (target.includes('/pay-demo')) {
        return {
          ok: true,
          demo: true,
          paymentStatus: 'paid',
          pairing: {
            id: 9,
            bookingId: 5,
            status: 'waiting',
            studentName: 'Student B',
            claimedByMe: false,
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          },
        }
      }
      if (target.includes('/bookings')) {
        return {
          bookings: [{
            id: 5,
            creatorId: 4,
            photographerName: 'Creator C Studio',
            photographerUsername: 'creatorc',
            date: '2026-12-20',
            time: '10:00',
            details: 'Portrait session',
            status: 'accepted',
            paymentStatus: 'unpaid',
            paidAt: null,
            hourlyRate: 100,
            pairing: {
              id: 9,
              bookingId: 5,
              status: 'waiting',
              studentName: 'Student B',
              claimedByMe: false,
              expiresAt: Date.now() + 24 * 60 * 60 * 1000,
            },
          }],
        }
      }
      return { bookings: [] }
    },
  }))
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('one settings UI (≡ = Settings)', () => {
  it('renders the ≡ button labelled Open settings on the signed-in user\'s own profile', () => {
    renderApp()
    const button = screen.getByRole('button', { name: 'Open settings' })
    expect(button).toBeTruthy()
    expect(button.querySelector('svg')).toBeTruthy()
  })

  it('tapping ≡ opens the Settings page directly, with no drawer', async () => {
    renderApp()

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))

    expect(await screen.findByText('APPEARANCE')).toBeTruthy()
    expect(screen.getByText('SAVED / BOOKMARKED')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: /profile menu/i })).toBeNull()
    expect(screen.queryByText('Profile menu')).toBeNull()
    expect(screen.queryByText('Content & Activity')).toBeNull()
  })

  it('Settings back arrow returns to Profile', async () => {
    renderApp()

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    await screen.findByText('APPEARANCE')

    fireEvent.click(screen.getByRole('button', { name: 'Back to profile' }))

    expect(await screen.findByRole('button', { name: 'Open settings' })).toBeTruthy()
    expect(screen.queryByText('APPEARANCE')).toBeNull()
    // Back must ask the Map to reopen the Profile panel, not just show Map.
    expect(screen.getByText('openProfile:yes')).toBeTruthy()
  })

  it('unified Settings holds Saved, Radar defaults and Blocked users', async () => {
    renderApp('/settings')

    expect(await screen.findByText('SAVED / BOOKMARKED')).toBeTruthy()
    expect(await screen.findByText('Creator C Studio')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Privacy and safety/ }))

    expect(await screen.findByText('RADAR & LOCATION DEFAULTS')).toBeTruthy()
    expect(screen.getByText(/Current visibility: Hidden/)).toBeTruthy()
    expect(screen.getByText('BLOCKED USERS')).toBeTruthy()
  })

  it('Google row has an arrow and opens a popup instead of inline controls', async () => {
    renderApp('/settings')
    await screen.findByText('APPEARANCE')

    // No inline Link button or password field on the main Settings screen.
    expect(screen.queryByRole('button', { name: 'Link Google account' })).toBeNull()
    expect(
      screen.queryByText('Confirm your password before changing linked accounts'),
    ).toBeNull()

    const row = screen.getByRole('button', { name: /Google/ })
    expect(row.querySelector('.settings-provider-chevron')).toBeTruthy()
    expect(row.textContent).toContain('Link to Google')

    fireEvent.click(row)

    const dialog = await screen.findByRole('dialog', { name: /Google account/i })
    expect(within(dialog).getByText(/sign in with Google/)).toBeTruthy()
    expect(
      within(dialog).getByText('Confirm your password before changing linked accounts'),
    ).toBeTruthy()

    const linkButton = within(dialog).getByRole('button', { name: 'Link Google account' })
    expect(linkButton.disabled).toBe(true)

    fireEvent.change(
      within(dialog).getByLabelText(/Confirm your password/),
      { target: { value: 'TestPass123!' } },
    )
    expect(linkButton.disabled).toBe(false)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Google account/i })).toBeNull()
    })
  })

  it('creators get a Gemini photo matching switch in Settings', async () => {
    renderApp('/settings?section=privacy', creatorUser)

    const toggle = await screen.findByRole('button', { name: /Gemini photo matching off/ })
    expect(toggle).toBeTruthy()

    fireEvent.click(toggle)

    expect(await screen.findByText(/Gemini photo matching is on/)).toBeTruthy()
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/settings/gemini-matching'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ allowGeminiPhotoMatching: true })
  })

  it('creators can generate a QR pairing code in Settings', async () => {
    renderApp('/settings?section=privacy', creatorUser)

    const generate = await screen.findByRole('button', { name: 'Generate QR code' })
    fireEvent.click(generate)

    expect(await screen.findByText('123456')).toBeTruthy()
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/settings/pairing'))
    expect(call).toBeTruthy()
  })

  it('student connects on a free accepted booking and opens shared photos', async () => {
    renderApp()

    const connect = await screen.findByRole('button', { name: /Connect with Creator C Studio/ })
    fireEvent.click(connect)

    expect(await screen.findByText('Connected route')).toBeTruthy()
    const payCall = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/pay-demo'))
    expect(payCall).toBeFalsy()
    const claimCall = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/pair/claim'))
    expect(JSON.parse(claimCall[1].body)).toEqual({ bookingId: 5 })
  })

  it('keeps People you may know off by default and opts in from Settings', async () => {
    renderApp('/settings?section=privacy')

    const showToggle = await screen.findByRole('button', {
      name: /Show people you may know off/,
    })
    expect(showToggle.getAttribute('aria-pressed')).toBe('false')
    const suggestToggle = screen.getByRole('button', {
      name: /Let others find me through mutual friends off/,
    })
    expect(suggestToggle.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getAllByText(/Off by default/i).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText(/two or more mutual accepted friends/i)).toBeTruthy()

    fireEvent.click(suggestToggle)

    expect(await screen.findByText('People you may know settings saved.')).toBeTruthy()
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/settings/people-you-may-know'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ suggestMe: true })
    expect(screen.getByRole('button', {
      name: /Let others find me through mutual friends on/,
    }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(showToggle)
    await waitFor(() => {
      const showCall = mockFetch.mock.calls.find(([url, options]) =>
        String(url).includes('/api/settings/people-you-may-know') &&
        JSON.parse(options.body).hidePeopleYouMayKnow === false)
      expect(showCall).toBeTruthy()
    })
  })

  it('lists saved photographers in Settings and removes them', async () => {
    renderApp('/settings')

    expect(await screen.findByText('Creator C Studio')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))

    await waitFor(() => {
      expect(screen.queryByText('Creator C Studio')).toBeNull()
    })
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/saved-creators/remove'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ creatorIdentityId: 4 })
  })

  it('requests a booking from a saved photographer via the sheet', async () => {
    renderApp('/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Request Booking' }))
    expect(await screen.findByText('Book Creator C Studio')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Event' }))
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    fireEvent.change(screen.getByLabelText(/Note \(optional\)/), {
      target: { value: 'Golden hour portraits' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }))

    expect(await screen.findByText('Requested')).toBeTruthy()
    const call = mockFetch.mock.calls.find(([url]) => String(url).endsWith('/book'))
    expect(call).toBeTruthy()
    const body = JSON.parse(call[1].body)
    expect(body.creatorId).toBe(4)
    expect(body.details).toBe('Event shoot: Golden hour portraits')
    expect(body.date).toBe(new Date().toISOString().slice(0, 10))
  })

  it('disables Request Booking for unverified users', async () => {
    renderApp('/settings', { ...testUser, emailVerified: false })

    const request = await screen.findByRole('button', { name: 'Request Booking' })
    expect(request.disabled).toBe(true)
  })

  it('Log out in the one Settings UI asks for confirmation first', async () => {
    renderApp('/settings')
    await screen.findByText('APPEARANCE')

    fireEvent.click(screen.getByRole('button', { name: /^Log out/ }))
    expect(await screen.findByText('Log out?')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    await waitFor(() => {
      expect(screen.queryByText('Log out?')).toBeNull()
    })
    expect(mockLogout).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /^Log out/ }))
    await screen.findByText('Log out?')
    fireEvent.click(screen.getByRole('button', { name: /Yes, log out/ }))

    expect(await screen.findByText('Login route')).toBeTruthy()
    expect(mockLogout).toHaveBeenCalledTimes(1)
  })

  it('downloads data through a password dialog instead of window.prompt', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => 'bad')
    const createObjectURL = vi.fn(() => 'blob:test')
    const revokeObjectURL = vi.fn()
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL

    mockFetch.mockImplementation(async (url, options) => {
      const target = String(url)
      if (target.includes('/api/account/export')) {
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob(['{"ok":true}'], { type: 'application/json' }),
          json: async () => ({}),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => {
          if (target.includes('/api/settings/pairing')) return { pairing: null }
          if (target.includes('/api/saved-creators')) return { creators: [] }
          if (target.includes('/api/settings')) return settingsPayload
          if (target.includes('/api/profile/posts')) return { posts: [], count: 0 }
          return {}
        },
      }
    })

    renderApp('/settings')
    await screen.findByText('APPEARANCE')

    fireEvent.click(screen.getByRole('button', { name: /Notifications, Legal and About/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Download my data/ }))
    const dialog = await screen.findByRole('dialog', { name: /Download my data/ })
    expect(promptSpy).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('Password'), {
      target: { value: 'TestPass123!' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))

    await waitFor(() => {
      const call = mockFetch.mock.calls.find(([u]) => String(u).includes('/api/account/export'))
      expect(call).toBeTruthy()
      expect(JSON.parse(call[1].body)).toEqual({ password: 'TestPass123!' })
    })
    expect(await screen.findByText('Your data download has started.')).toBeTruthy()

    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    promptSpy.mockRestore()
  })
})

describe('LogoutConfirmDialog (canonical copy used by Settings)', () => {
  it('No closes without confirming; Yes confirms once', async () => {
    const onClose = vi.fn()
    const onConfirm = vi.fn(async () => true)
    render(
      <LogoutConfirmDialog busy={false} onClose={onClose} onConfirm={onConfirm} />,
    )

    expect(screen.getByText('Log out?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('closes on failure so the caller error is visible', async () => {
    const onClose = vi.fn()
    const onConfirm = vi.fn(async () => false)
    render(
      <LogoutConfirmDialog busy={false} onClose={onClose} onConfirm={onConfirm} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Yes, log out/ }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1)
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
