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
  role: 'client',
  faceMatchOptIn: false,
  hidePeopleYouMayKnow: false,
  suggestMe: true,
  pymkPromptAnswered: true,
  activeIdentity: {
    id: 2,
    type: 'personal',
    name: 'Student B',
    username: 'studentb',
  },
}

let mockFetch
let saveRateLimited = false
let pymkRerollStatus = 200
let publicConfig = {}

beforeEach(() => {
  saveRateLimited = false
  pymkRerollStatus = 200
  publicConfig = {}
  mockFetch = vi.fn(async (url, options) => {
    const target = String(url)
    if (target.includes('/api/public-config')) {
      return { ok: true, status: 200, json: async () => publicConfig }
    }
    if (saveRateLimited && target.includes('/api/saved-creators')) {
      return {
        ok: false,
        status: 429,
        json: async () => ({
          error: 'Too many saves. Please wait a moment and try again.',
          retryAfterSeconds: 30,
        }),
      }
    }
    if (target.includes('/api/suggestions/people/reroll')) {
      if (pymkRerollStatus !== 200) {
        return {
          ok: false,
          status: pymkRerollStatus,
          json: async () => ({ error: 'You can re-roll People you may know once per day.' }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          people: [{
            id: 5,
            identityId: 8,
            username: 'studentc',
            name: 'Student C',
            photoUrl: null,
            mutualFriends: 2,
          }],
        }),
      }
    }
    if (target.includes('/api/suggestions/people/not-interested')) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (target.includes('/api/settings/people-you-may-know')) {
      const body = options?.body ? JSON.parse(options.body) : {}
      const hide = body.promptChoice === 'turn_on'
        ? false
        : body.promptChoice === 'not_now'
          ? true
          : body.hidePeopleYouMayKnow ?? true
      const suggest = body.promptChoice === 'turn_on'
        ? true
        : body.promptChoice === 'not_now'
          ? false
          : body.suggestMe ?? false
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          hidePeopleYouMayKnow: hide,
          suggestMe: suggest,
          pymkPromptAnswered: true,
        }),
      }
    }
    let payload = {}
    if (target.includes('/api/suggestions/people')) {
      payload = {
        people: [{
          id: 3,
          identityId: 7,
          username: 'studenta',
          name: 'Student A',
          photoUrl: null,
          mutualFriends: 3,
        }],
      }
    } else if (target.includes('/api/friends/requests')) {
      payload = { ok: true, message: 'Friend request sent.' }
    } else if (target.includes('/api/suggestions/fellow-creators')) {
      payload = {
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
    } else if (target.includes('/api/saved-creators')) {
      payload = { ok: true, saved: true, creatorIdentityId: 4 }
    } else if (target.includes('/api/feed')) {
      payload = {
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
    return { ok: true, status: 200, json: async () => payload }
  })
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
    const pymkRail = screen.getByRole('region', { name: 'People you may know' })
    expect(within(pymkRail).getByText('3 mutual friends')).toBeTruthy()
    expect(within(pymkRail).getByText('@studenta')).toBeTruthy()
    expect(within(pymkRail).queryByText(/shared event|Going to|Booked Creator|Creator C Studio/)).toBeNull()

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

  it('hides Fellow Creators and save controls when the features are off', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel onCreatePost={vi.fn()} user={testUser} />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Golden hour shoot')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Fellow creators' })).toBeNull()
    expect(screen.queryByText('Fellow Creators')).toBeNull()
    expect(screen.queryByRole('button', { name: /Save photographer/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Unsave photographer/ })).toBeNull()
    expect(mockFetch.mock.calls.some(([url]) =>
      String(url).includes('/api/saved-creators'))).toBe(false)
  })

  it('rolls back the save toggle and shows a wait message when rate limited', async () => {
    saveRateLimited = true
    publicConfig = { driveEnabled: true, fellowCreatorsEnabled: true }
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

  it('hides the rail by default and remembers Not now from the one-time prompt', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel
          onCreatePost={vi.fn()}
          user={{
            ...testUser,
            hidePeopleYouMayKnow: true,
            suggestMe: false,
            pymkPromptAnswered: false,
          }}
        />
      </MemoryRouter>,
    )

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/uses only mutual accepted friends/i)).toBeTruthy()
    expect(within(dialog).getByText(/name, profile photo, and mutual-friend count/i)).toBeTruthy()
    expect(within(dialog).getByText(/not your location, events, bookings/i)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'People you may know' })).toBeNull()
    expect(mockFetch.mock.calls.some(([url]) =>
      String(url).includes('/api/suggestions/people'))).toBe(false)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/settings/people-you-may-know'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ promptChoice: 'not_now' })
    expect(screen.queryByRole('region', { name: 'People you may know' })).toBeNull()
    expect(mockFetch.mock.calls.some(([url]) =>
      String(url).includes('/api/suggestions/people'))).toBe(false)
  })

  it('turns suggestions on from the one-time prompt and loads the rail', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel
          onCreatePost={vi.fn()}
          user={{
            ...testUser,
            hidePeopleYouMayKnow: true,
            suggestMe: false,
            pymkPromptAnswered: false,
          }}
        />
      </MemoryRouter>,
    )

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/settings/people-you-may-know'))
    expect(JSON.parse(call[1].body)).toEqual({ promptChoice: 'turn_on' })
    expect(await screen.findByRole('region', { name: 'People you may know' })).toBeTruthy()
    expect(screen.getByText('3 mutual friends')).toBeTruthy()
  })

  it('hides a card with Not interested and records the candidate id', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel onCreatePost={vi.fn()} user={testUser} />
      </MemoryRouter>,
    )

    await screen.findByText('Student A')
    fireEvent.click(screen.getByRole('button', { name: 'Not interested in Student A' }))

    await waitFor(() => expect(screen.queryByText('Student A')).toBeNull())
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/suggestions/people/not-interested'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({ userId: 3 })
  })

  it('re-rolls the rail once and disables the re-roll button', async () => {
    render(
      <MemoryRouter>
        <PostFeedPanel onCreatePost={vi.fn()} user={testUser} />
      </MemoryRouter>,
    )

    await screen.findByText('Student A')
    fireEvent.click(screen.getByRole('button', { name: 'Re-roll' }))

    expect(await screen.findByText('Student C')).toBeTruthy()
    expect(screen.getByText('2 mutual friends')).toBeTruthy()
    expect(screen.queryByText('Student A')).toBeNull()
    const rerolled = screen.getByRole('button', { name: 'Re-rolled today' })
    expect(rerolled.disabled).toBe(true)
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).includes('/api/suggestions/people/reroll'))
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1].body)).toEqual({})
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

    expect(await screen.findByRole('heading', { name: 'Discover' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Find My Photos/ })).toBeNull()
    expect(screen.queryByText('People you may know')).toBeNull()
    expect(mockFetch.mock.calls.some(([url]) =>
      String(url).includes('/api/suggestions/people'))).toBe(false)
  })
})
