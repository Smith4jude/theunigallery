import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import './Friends.css'

const EMPTY_FRIENDSHIPS = {
  friends: [],
  incomingRequests: [],
  outgoingRequests: [],
}

function readFriendships(data) {
  if (!data || !Array.isArray(data.friends) ||
      !Array.isArray(data.incomingRequests) ||
      !Array.isArray(data.outgoingRequests)) {
    throw new Error('The Friends response was invalid. Try again.')
  }
  return {
    friends: data.friends,
    incomingRequests: data.incomingRequests,
    outgoingRequests: data.outgoingRequests,
  }
}

function FriendRow({ item, actions, confirmation }) {
  return (
    <li className="friends-row">
      <span className="friends-row__avatar" aria-hidden="true">
        {item.avatarInitials || 'U'}
      </span>
      <span className="friends-row__identity">
        <strong>{item.displayName}</strong>
        <span>{item.username ? `@${item.username}` : ''}</span>
      </span>
      <div className="friends-row__actions">
        {confirmation || actions}
      </div>
    </li>
  )
}

export default function Friends() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const [friendships, setFriendships] = useState(EMPTY_FRIENDSHIPS)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [username, setUsername] = useState('')
  const [isRequesting, setIsRequesting] = useState(false)
  const [requestError, setRequestError] = useState('')
  const [failedRequestUsername, setFailedRequestUsername] = useState('')
  const [requestNotice, setRequestNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [failedAction, setFailedAction] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [removeConfirmation, setRemoveConfirmation] = useState(null)
  const personalActive = user?.activeIdentity?.type === 'personal'
  const emailVerified = user?.emailVerified === true

  const fetchFriendships = useCallback(async () => {
    return readFriendships(await requestJson('/api/friends'))
  }, [])

  async function loadFriendships() {
    try {
      setFriendships(await fetchFriendships())
      setLoadError('')
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Could not load Friends.'))
    } finally {
      setIsLoading(false)
    }
  }

  function retryLoadingFriendships() {
    setIsLoading(true)
    setLoadError('')
    setLoadAttempt((attempt) => attempt + 1)
  }

  useEffect(() => {
    if (!personalActive || !emailVerified) return
    let active = true
    void fetchFriendships()
      .then((data) => {
        if (!active) return
        setFriendships(data)
        setLoadError('')
      })
      .catch((error) => {
        if (active) setLoadError(getErrorMessage(error, 'Could not load Friends.'))
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => {
      active = false
    }
  }, [emailVerified, fetchFriendships, loadAttempt, personalActive])

  async function submitRequest(event) {
    event.preventDefault()
    const requestedUsername = username.trim()
    setRequestError('')
    setRequestNotice('')
    setFailedRequestUsername('')
    setIsRequesting(true)
    try {
      const response = await requestJson('/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ username: requestedUsername }),
      })
      if (typeof response?.message !== 'string') {
        throw new Error('The friend request response was invalid. Try again.')
      }
      setRequestNotice(response.message)
      setUsername('')
      await loadFriendships()
    } catch (error) {
      setRequestError(getErrorMessage(error, 'Could not send the friend request.'))
      setFailedRequestUsername(requestedUsername)
    } finally {
      setIsRequesting(false)
    }
  }

  async function runAction(path) {
    setActionError('')
    setFailedAction('')
    setBusyAction(path)
    try {
      const data = await requestJson(path, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setFriendships(readFriendships(data))
      setRemoveConfirmation(null)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update this friendship.'))
      setFailedAction(path)
    } finally {
      setBusyAction('')
    }
  }

  async function retryRequest() {
    setUsername(failedRequestUsername)
    setRequestError('')
    setRequestNotice('')
    setIsRequesting(true)
    try {
      const response = await requestJson('/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ username: failedRequestUsername }),
      })
      if (typeof response?.message !== 'string') {
        throw new Error('The friend request response was invalid. Try again.')
      }
      setRequestNotice(response.message)
      setUsername('')
      setFailedRequestUsername('')
      await loadFriendships()
    } catch (error) {
      setRequestError(getErrorMessage(error, 'Could not send the friend request.'))
    } finally {
      setIsRequesting(false)
    }
  }

  return (
    <main className="friends-screen">
      <div className="friends-shell">
        <header className="friends-header">
          <button
            aria-label="Go back"
            className="friends-header__back"
            onClick={() => {
              // Opened from the Map's "Find friends" shortcut: return to the Map
              // as it was, without forcing the profile panel open.
              if (location.state?.from === 'map') {
                navigate(-1)
                return
              }
              navigate('/home', { state: { openProfile: true } })
            }}
            type="button"
          >
            {'‹ Back'}
          </button>
          <div>
            <p className="friends-header__eyebrow">YOUR COMMUNITY</p>
            <h1>Friends</h1>
          </div>
        </header>

        {!personalActive ? (
          <section className="friends-card" aria-labelledby="friends-personal-title">
            <h2 id="friends-personal-title">Switch to Personal profile</h2>
            <p>Friends are managed from your Personal profile.</p>
            <button
              className="friends-secondary"
              onClick={() => navigate('/home', { state: { openProfile: true } })}
              type="button"
            >
              Return to Profile
            </button>
          </section>
        ) : !emailVerified ? (
          <section className="friends-card" aria-labelledby="friends-verify-title">
            <h2 id="friends-verify-title">Verify your email</h2>
            <p>Verify your email before managing friend requests.</p>
            <Link className="friends-secondary" to="/verify-email">Verify email</Link>
          </section>
        ) : (
          <>
            <section className="friends-card" aria-labelledby="friends-add-title">
              <h2 id="friends-add-title">Add by username</h2>
              <form className="friends-add-form" onSubmit={(event) => void submitRequest(event)}>
                <label htmlFor="friends-username">Exact username</label>
                <input
                  autoComplete="off"
                  id="friends-username"
                  maxLength={32}
                  onChange={(event) => setUsername(event.target.value.normalize ? event.target.value.normalize('NFKC') : event.target.value)}
                  spellCheck="false"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={username}
                />
                <button disabled={isRequesting || !username.trim()} type="submit">
                  {isRequesting ? 'Sending…' : 'Send request'}
                </button>
              </form>
              {requestNotice && <p className="friends-notice" role="status">{requestNotice}</p>}
              {requestError && (
                <div className="friends-error" role="alert">
                  <p>{requestError}</p>
                  {failedRequestUsername && (
                    <button disabled={isRequesting} onClick={() => void retryRequest()} type="button">
                      Retry
                    </button>
                  )}
                </div>
              )}
            </section>

            {loadError && (
              <section className="friends-error friends-error--panel" role="alert">
                <p>{loadError}</p>
                <button onClick={retryLoadingFriendships} type="button">
                  Retry
                </button>
              </section>
            )}
            {actionError && (
              <section className="friends-error friends-error--panel" role="alert">
                <p>{actionError}</p>
                {failedAction && (
                  <button
                    disabled={Boolean(busyAction)}
                    onClick={() => void runAction(failedAction)}
                    type="button"
                  >
                    Retry
                  </button>
                )}
              </section>
            )}
            {isLoading ? (
              <section className="friends-card" role="status" aria-live="polite">
                Loading Friends…
              </section>
            ) : !loadError && (
              <>
                <section className="friends-card" aria-labelledby="friends-requests-title">
                  <h2 id="friends-requests-title">Requests</h2>
                  {friendships.incomingRequests.length ? (
                    <ul className="friends-list">
                      {friendships.incomingRequests.map((item) => (
                        <FriendRow
                          key={item.friendshipId}
                          item={item}
                          actions={(
                            <>
                              <button
                                disabled={Boolean(busyAction)}
                                onClick={() => void runAction(
                                  `/api/friends/requests/${item.otherUserId}/accept`,
                                )}
                                type="button"
                              >
                                Accept
                              </button>
                              <button
                                className="friends-row__quiet"
                                disabled={Boolean(busyAction)}
                                onClick={() => void runAction(
                                  `/api/friends/requests/${item.otherUserId}/decline`,
                                )}
                                type="button"
                              >
                                Decline
                              </button>
                            </>
                          )}
                        />
                      ))}
                    </ul>
                  ) : (
                    <>
                      <p className="friends-empty">No friend requests.</p>
                      <p className="friends-empty__hint">New requests will appear here. Add someone using the form above.</p>
                    </>
                  )}
                </section>

                <section className="friends-card" aria-labelledby="friends-list-title">
                  <h2 id="friends-list-title">My friends</h2>
                  {friendships.friends.length ? (
                    <ul className="friends-list">
                      {friendships.friends.map((item) => (
                        <FriendRow
                          key={item.friendshipId}
                          item={item}
                          confirmation={removeConfirmation === item.otherUserId ? (
                            <>
                              <span className="friends-remove-confirm">Remove friend?</span>
                              <button
                                disabled={Boolean(busyAction)}
                                onClick={() => void runAction(
                                  `/api/friends/${item.otherUserId}/remove`,
                                )}
                                type="button"
                              >
                                Confirm
                              </button>
                              <button
                                className="friends-row__quiet"
                                onClick={() => setRemoveConfirmation(null)}
                                type="button"
                              >
                                Keep
                              </button>
                            </>
                          ) : (
                            <button
                              className="friends-row__quiet"
                              disabled={Boolean(busyAction)}
                              onClick={() => setRemoveConfirmation(item.otherUserId)}
                              type="button"
                            >
                              Remove
                            </button>
                          )}
                        />
                      ))}
                    </ul>
                  ) : (
                    <>
                      <p className="friends-empty">You haven’t added any friends yet.</p>
                      <p className="friends-empty__hint">Send a request with the add-friend form above, then share your location with friends from your profile.</p>
                    </>
                  )}
                </section>

                <section className="friends-card" aria-labelledby="friends-sent-title">
                  <h2 id="friends-sent-title">Sent</h2>
                  {friendships.outgoingRequests.length ? (
                    <ul className="friends-list">
                      {friendships.outgoingRequests.map((item) => (
                        <FriendRow
                          key={item.friendshipId}
                          item={item}
                          actions={(
                            <button
                              className="friends-row__quiet"
                              disabled={Boolean(busyAction)}
                              onClick={() => void runAction(
                                `/api/friends/requests/${item.otherUserId}/cancel`,
                              )}
                              type="button"
                            >
                              Cancel
                            </button>
                          )}
                        />
                      ))}
                    </ul>
                  ) : (
                    <>
                      <p className="friends-empty">No sent requests.</p>
                      <p className="friends-empty__hint">Requests you send will appear here until they are answered.</p>
                    </>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </main>
  )
}
