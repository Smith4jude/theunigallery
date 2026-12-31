import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthContext from './context/authContext.js'
import Register from './Register.jsx'

let mockFetch

beforeEach(() => {
  mockFetch = vi.fn(async (url) => {
    const target = String(url)
    if (target.includes('/api/username-availability')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ available: true, suggestions: [] }),
      }
    }
    throw new Error(`Unexpected fetch: ${target}`)
  })
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderRegister() {
  return render(
    <AuthContext.Provider value={{ refreshSession: vi.fn() }}>
      <MemoryRouter initialEntries={['/register']}>
        <Register />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

describe('Register', () => {
  it('renders the account form and enables submit after a suggested username is available', async () => {
    renderRegister()

    expect(screen.getByRole('heading', { name: 'CREATE YOUR ACCOUNT' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: /Display name/ })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: /Username/ })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: /Email/ })).toBeTruthy()
    expect(screen.getByLabelText(/^Password/)).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /18 years or older/ })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /I agree to the/ })).toBeTruthy()

    const submit = screen.getByRole('button', { name: 'CREATE ACCOUNT' })
    expect(submit.disabled).toBe(true)

    fireEvent.change(screen.getByRole('textbox', { name: /Display name/ }), {
      target: { value: 'Alex Rivera' },
    })
    fireEvent.click(screen.getByRole('button', { name: '@alex_rivera' }))

    expect(screen.getByRole('textbox', { name: /Username/ }).value).toBe('alex_rivera')

    await waitFor(() => {
      expect(screen.getByText('@alex_rivera is available')).toBeTruthy()
      expect(submit.disabled).toBe(false)
    }, { timeout: 2000 })
    expect(mockFetch.mock.calls.some(([url]) =>
      String(url).includes('/api/username-availability?name=alex_rivera'))).toBe(true)
  })

  it('keeps typed case in the box, shows lowercase conversion below, and checks it live', async () => {
    renderRegister()

    const username = screen.getByRole('textbox', { name: /Username/ })
    fireEvent.change(username, { target: { value: 'Alex' } })

    // Typed case stays visible; conversion underneath is what is checked.
    expect(username.value).toBe('Alex')
    expect(screen.getByText('Converted to @alex — usernames are lowercase.')).toBeTruthy()

    await waitFor(() => {
      expect(screen.getByText('@alex is available')).toBeTruthy()
    }, { timeout: 2000 })
    expect(screen.getByRole('button', { name: 'CREATE ACCOUNT' }).disabled).toBe(false)
  })
})
