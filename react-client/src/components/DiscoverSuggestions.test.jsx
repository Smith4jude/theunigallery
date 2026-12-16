import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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
let saveRateLimited = false

beforeEach(() => {
  saveRateLimited = false
  mockFetch = vi.fn(async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      const target = String(url)
      if (saveRateLimited && target.includes('/api/saved-creators')) {
        return {
          ok: false,
          error: 'Too many saves. Please wait a moment and try again.',
          retryAfterSeconds: 30,
        }
      }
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
      if (target.includes('/api/suggestions/fellow-creators')) {
        return {
          creators: [{
            creatorIdentityId: 4,
            userId: 3,
            businessName: 'Creator C Studio',
            username: 'creatorc',
            category: 'Portrait',
            photoUrl: null,
            mutualSavers: 2,
            saversCount: 2,
          }],
        }
      }
      if (target.includes('/api/saved-creators')) {
        return { ok: true, saved: true, creatorIdentityId: 4 }
      }
      if (target.includes('/api/feed')) {
        return {
          items: [{
            id: 11,
            type: 'photo',
            identity: {
              id: 4,
              type: 'creator',
              businessName: 'Creator C Studio',
              username: 'creatorc',
            },
            caption: 'Golden hour shoot',
            photoUrl: '/api/posts/11/photo',
            likeCount: 0,
            viewerLiked: false,
            commentCount: 0,
            savedByViewer: false,
            createdAt: '2026-12-14T10:00:00.000Z',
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

  it('shows Fellow Creators and saves a photographer directly from a post', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel onCreatePost={vi.fn()} user={testUser} />
      </MemoryRouter>,
    )

    const rail = await screen.findByRole('region', { name: 'Fellow creators' })
    expect(within(rail).getByText('Creator C Studio')).toBeTruthy()
    expect(within(rail).getByText(/2\+ friends saved this creator/)).toBeTruthy()

    const saveButtons = await screen.findAllByRole('button', {
      name: /Save photographer Creator C Studio/,
    })
    fireEvent.click(saveButtons[0])

    expect(await screen.findAllByRole('button', {
      name: /Unsave photographer Creator C Studio/,
    })).toBeTruthy()
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/saved-creators'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ creatorIdentityId: 4 })
  })

  it('rolls back the save toggle and shows a wait message when rate limited', async () => {
    saveRateLimited = true
    render(
      <MemoryRouter>
        <PostFeedPanel onCreatePost={vi.fn()} user={testUser} />
      </MemoryRouter>,
    )

    const saveButtons = await screen.findAllByRole('button', {
      name: /Save photographer Creator C Studio/,
    })
    fireEvent.click(saveButtons[0])

    const alerts = await screen.findAllByRole('alert')
    expect(alerts.some((el) => el.textContent.includes('Please wait 30s'))).toBe(true)
    expect(
      (await screen.findAllByRole('button', { name: /Save photographer Creator C Studio/ }))
        .length,
    ).toBeGreaterThan(0)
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
