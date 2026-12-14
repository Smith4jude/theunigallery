import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PostFeedPanel from './PostFeedPanel.jsx'

const testUser = {
  username: 'studentb',
  email: 'studentb@example.test',
  emailVerified: true,
  faceMatchOptIn: false,
  activeIdentity: {
    id: 2,
    type: 'personal',
    name: 'Student B',
    username: 'studentb',
  },
}

let mockFetch

beforeEach(() => {
  mockFetch = vi.fn(async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      const target = String(url)
      if (target.includes('/api/suggestions/people')) {
        return {
          people: [{
            id: 3,
            identityId: 7,
            username: 'studenta',
            name: 'Student A',
            photoUrl: null,
            mutualFriends: 3,
            sharedCreators: ['Creator C Studio'],
            sharedEvents: [],
          }],
        }
      }
      if (target.includes('/api/friends/requests')) {
        return { ok: true, message: 'Friend request sent.' }
      }
      if (target.includes('/api/feed')) return { items: [] }
      return {}
    },
  }))
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('People you may know (Discover)', () => {
  it('shows the rail with mutuals and sends a friend request on Add', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel onCreatePost={vi.fn()} user={testUser} />
      </MemoryRouter>,
    )

    expect(await screen.findByText('People you may know')).toBeTruthy()
    expect(screen.getByText(/2\+ mutual friends/)).toBeTruthy()
    expect(screen.queryByText(/Booked Creator/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    const sent = await screen.findByRole('button', { name: /Request sent to Student A/ })
    expect(sent.textContent).toBe('Request sent')
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/friends/requests'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ username: 'studenta' })

    // Facebook-style: tapping "Request sent" asks first; Cancel keeps it.
    fireEvent.click(sent)
    expect(await screen.findByText('Remove friend request?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByText('Remove friend request?')).toBeNull()
    })
    expect(screen.getByRole('button', { name: /Request sent to Student A/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Request sent to Student A/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))

    expect(await screen.findByRole('button', { name: 'Add' })).toBeTruthy()
    const cancelCall = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/friends/requests/3/cancel'))
    expect(cancelCall).toBeTruthy()
  })

  it('hides the rail when the user opted out', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel
          onCreatePost={vi.fn()}
          user={{ ...testUser, hidePeopleYouMayKnow: true }}
        />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('button', { name: /Find My Photos/ })).toBeTruthy()
    expect(screen.queryByText('People you may know')).toBeNull()
  })
})
