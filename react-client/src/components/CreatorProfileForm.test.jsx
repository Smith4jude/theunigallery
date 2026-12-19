import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CreatorProfileForm from './CreatorProfileForm.jsx'

const savedProfile = {
  businessName: 'Studio Test',
  category: 'Portrait',
  bio: '',
  gear: ['Camera body'],
  acceptBookings: false,
  hourlyRateMinor: 10_000,
  profilePhotoUrl: 'data:image/jpeg;base64,AAAA',
}

let mockFetch
let profilePosts

beforeEach(() => {
  profilePosts = []
  mockFetch = vi.fn(async (url, options = {}) => {
    const target = String(url)
    if (target.includes('/api/creator-profile/name-availability')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, available: true }),
      }
    }
    if (target === '/api/creator-profile' && options.method === 'POST') {
      profilePosts.push(JSON.parse(options.body))
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, creator: { id: 1 } }),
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

describe('CreatorProfileForm wizard steps', () => {
  it('advances from Gear to Pricing without saving until SAVE AND CONTINUE', async () => {
    const onSaved = vi.fn()
    render(
      <CreatorProfileForm
        emailVerified
        onSaved={onSaved}
        profile={savedProfile}
      />,
    )

    expect(await screen.findByText('Available', {}, { timeout: 2000 })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'NEXT' }))
    expect(screen.getByText('Step 2 of 3: Gear')).toBeTruthy()

    const gearNext = screen.getByRole('button', { name: 'NEXT' })
    const gearNextClick = createEvent.click(gearNext)
    fireEvent(gearNext, gearNextClick)
    const saveButton = screen.getByRole('button', { name: 'SAVE AND CONTINUE' })

    expect(screen.getByText('Step 3 of 3: Pricing')).toBeTruthy()
    // In a real browser the default action runs after React swaps the step;
    // cancel the click and replace the node so NEXT can never submit the form.
    expect(gearNextClick.defaultPrevented).toBe(true)
    expect(saveButton).not.toBe(gearNext)
    expect(profilePosts).toHaveLength(0)
    expect(onSaved).not.toHaveBeenCalled()

    fireEvent.click(saveButton)

    await waitFor(() => {
      expect(profilePosts).toHaveLength(1)
    })
    expect(profilePosts[0].businessName).toBe('Studio Test')
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})
