import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import {
  MemoryRouter,
  Outlet,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthContext from '../context/authContext.js'
import WhoAreYou from './WhoAreYou.jsx'

let mockFetch

function LocationLog({ onLocation }) {
  const location = useLocation()
  useEffect(() => {
    onLocation(location.pathname)
  }, [location.pathname, onLocation])
  return <Outlet />
}

function AuthHarness({ initialUser, nextUser, locations }) {
  const [user, setUser] = useState(initialUser)
  const refreshSession = async () => {
    setUser(nextUser)
    return { authenticated: true, user: nextUser }
  }
  return (
    <AuthContext.Provider value={{ user, refreshSession }}>
      <Routes>
        <Route element={<LocationLog onLocation={(path) => locations.push(path)} />}>
          <Route path="/who-are-you" element={<WhoAreYou />} />
          <Route path="/creator-setup" element={<div>creator setup page</div>} />
          <Route path="/home" element={<div>home page</div>} />
        </Route>
      </Routes>
    </AuthContext.Provider>
  )
}

beforeEach(() => {
  mockFetch = vi.fn(async (url) => {
    if (String(url).endsWith('/api/role')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          next: 'creator-setup',
          user: { role: 'photographer' },
        }),
      }
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('WhoAreYou role selection', () => {
  it('sends a new Digital Creator to /creator-setup and never to /home', async () => {
    const locations = []
    render(
      <MemoryRouter initialEntries={['/who-are-you']}>
        <AuthHarness
          initialUser={{ emailVerified: true, role: null }}
          nextUser={{ emailVerified: true, role: 'photographer' }}
          locations={locations}
        />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('radio', { name: /DIGITAL CREATOR/ }))
    fireEvent.click(screen.getByRole('button', { name: 'NEXT' }))

    expect(await screen.findByText('creator setup page')).toBeTruthy()
    await waitFor(() => {
      expect(locations).toContain('/creator-setup')
    })
    expect(locations).not.toContain('/home')
    expect(screen.queryByText('home page')).toBeNull()
  })
})
