import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import EmailVerificationNotice from './EmailVerificationNotice.jsx'
import Avatar from './Avatar.jsx'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { normalizeUsername } from '../lib/username.js'
import { compressPostPhoto } from '../photographerImageCompression.js'
import ReportDialog from './ReportDialog.jsx'
import './ChatPanel.css'

function identityName(identity) {
  return identity?.businessName || identity?.name || 'Gallery member'
}

function identityUsername(identity) {
  return identity?.username ? `@${identity.username}` : ''
}

function isCreatorIdentity(identity) {
  return Boolean(identity?.businessName) || identity?.type === 'creator'
}

function formatTime(timestamp) {
  const date = new Date(Number(timestamp))
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function creatorThreadsFromMessages(items, activeIdentityId) {
  const grouped = new Map()
  for (const message of items) {
    const peer = message.sender?.id === activeIdentityId
      ? message.recipient
      : message.sender
    if (!peer?.id || peer.id === activeIdentityId) continue
    const current = grouped.get(peer.id)
    if (!current || Number(message.time) > Number(current.lastMessage.time)) {
      grouped.set(peer.id, { peer, lastMessage: message })
    }
  }
  return [...grouped.values()].sort(
    (left, right) => Number(right.lastMessage.time) - Number(left.lastMessage.time),
  )
}

async function fetchInboxThreads(isCreator, activeIdentityId) {
  const data = await requestJson('/messages')
  if (isCreator) {
    return creatorThreadsFromMessages(
      Array.isArray(data.messages) ? data.messages : [],
      activeIdentityId,
    )
  }
  return Array.isArray(data.conversations)
    ? data.conversations.map((conversation) => ({
        peer: conversation.identity || conversation.creator,
        lastMessage: conversation.lastMessage,
      }))
    : []
}

async function fetchThreadMessages(peer, isCreator) {
  const data = isCreator
    ? await requestJson('/messages')
    : await requestJson(`/messages?identityId=${encodeURIComponent(peer.id)}`)
  const allMessages = Array.isArray(data.messages) ? data.messages : []
  return isCreator
    ? allMessages.filter((message) =>
        message.sender?.id === peer.id || message.recipient?.id === peer.id)
    : allMessages
}

export default function ChatPanel({ user, initialPeer = null }) {
  const [threads, setThreads] = useState([])
  const [activePeer, setActivePeer] = useState(initialPeer)
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [photoDraft, setPhotoDraft] = useState('')
  const [isPreparingPhoto, setIsPreparingPhoto] = useState(false)
  const [query, setQuery] = useState('')
  const [identityFilter, setIdentityFilter] = useState('all')
  const [isLoading, setIsLoading] = useState(Boolean(initialPeer?.id))
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState('')
  const [inboxError, setInboxError] = useState('')
  const [notice, setNotice] = useState('')
  const [reportedMessageId, setReportedMessageId] = useState(null)
  const photoInputRef = useRef(null)
  const activeIdentityId = user?.activeIdentity?.id
  const isCreator = user?.activeIdentity?.type === 'creator'

  const loadInbox = useCallback(async () => {
    if (!user?.emailVerified) return []
    try {
      const nextThreads = await fetchInboxThreads(isCreator, activeIdentityId)
      setThreads(nextThreads)
      setInboxError('')
      return nextThreads
    } catch (requestError) {
      setInboxError(getErrorMessage(requestError, 'Could not load your conversations.'))
      return []
    }
  }, [activeIdentityId, isCreator, user?.emailVerified])

  const loadThread = useCallback(async (peer) => {
    if (!peer?.id || !user?.emailVerified) return
    setIsLoading(true)
    setError('')
    setNotice('')
    try {
      const threadMessages = await fetchThreadMessages(peer, isCreator)
      setMessages(threadMessages)
      setActivePeer(peer)
      setError('')
    } catch (requestError) {
      setError(getErrorMessage(requestError, 'Could not load this conversation.'))
    } finally {
      setIsLoading(false)
    }
  }, [isCreator, user?.emailVerified])

  const refreshThread = useCallback(async (peer) => {
    if (!peer?.id || !user?.emailVerified) return
    try {
      const threadMessages = await fetchThreadMessages(peer, isCreator)
      setMessages(threadMessages)
      setError('')
    } catch (requestError) {
      setError(getErrorMessage(requestError, 'Could not refresh this conversation.'))
    }
  }, [isCreator, user?.emailVerified])

  useEffect(() => {
    if (!user?.emailVerified) return
    let active = true
    fetchInboxThreads(isCreator, activeIdentityId)
      .then((nextThreads) => {
        if (!active) return
        setThreads(nextThreads)
        setInboxError('')
      })
      .catch((requestError) => {
        if (active) {
          setInboxError(getErrorMessage(requestError, 'Could not load your conversations.'))
        }
      })
    return () => {
      active = false
    }
  }, [activeIdentityId, isCreator, user?.emailVerified])

  useEffect(() => {
    if (!user?.emailVerified) return undefined
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadInbox()
    }, 10000)
    return () => window.clearInterval(intervalId)
  }, [loadInbox, user?.emailVerified])

  useEffect(() => {
    if (!initialPeer?.id || !user?.emailVerified) return
    let active = true
    fetchThreadMessages(initialPeer, isCreator)
      .then((threadMessages) => {
        if (!active) return
        setMessages(threadMessages)
        setActivePeer(initialPeer)
        setError('')
        setIsLoading(false)
      })
      .catch((requestError) => {
        if (active) {
          setError(getErrorMessage(requestError, 'Could not load this conversation.'))
          setIsLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [initialPeer, isCreator, user?.emailVerified])

  useEffect(() => {
    if (!activePeer?.id || !user?.emailVerified) return undefined
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshThread(activePeer)
    }, 10000)
    return () => window.clearInterval(intervalId)
  }, [activePeer, refreshThread, user?.emailVerified])

  const sortedMessages = useMemo(
    () => [...messages].sort((left, right) => Number(left.time) - Number(right.time)),
    [messages],
  )
  const visibleThreads = useMemo(() => {
    const normalizedQuery = normalizeUsername(query)
    return threads.filter((thread) => {
      const peerIsCreator = isCreatorIdentity(thread.peer)
      const matchesFilter = identityFilter === 'all' ||
        (identityFilter === 'creators' && peerIsCreator) ||
        (identityFilter === 'students' && !peerIsCreator)
      return matchesFilter &&
        (!normalizedQuery ||
          normalizeUsername(thread.peer?.username) === normalizedQuery)
    })
  }, [identityFilter, query, threads])

  async function sendMessage(event) {
    event.preventDefault()
    const text = draft.trim()
    if ((!text && !photoDraft) || !activePeer?.id || isSending || !user?.emailVerified) return
    setError('')
    setNotice('')
    setIsSending(true)
    try {
      let imageUrl
      if (photoDraft) {
        const upload = await requestJson('/chat-upload', {
          method: 'POST',
          body: JSON.stringify({ image: photoDraft }),
        })
        if (!upload?.ok || typeof upload.imageUrl !== 'string') {
          throw new Error('The server returned an invalid photo upload response.')
        }
        imageUrl = upload.imageUrl
      }
      const data = await requestJson('/send-message', {
        method: 'POST',
        body: JSON.stringify({
          toIdentityId: activePeer.id,
          text,
          ...(imageUrl ? { imageUrl } : {}),
        }),
      })
      if (!data?.message?.id) throw new Error('The server returned an invalid message.')
      setMessages((current) => [...current, data.message])
      setDraft('')
      setPhotoDraft('')
      setNotice('Message sent.')
      await loadInbox()
    } catch (sendError) {
      setError(getErrorMessage(sendError, 'Could not send your message.'))
    } finally {
      setIsSending(false)
    }
  }

  async function handlePhotoChange(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setError('')
    setIsPreparingPhoto(true)
    try {
      setPhotoDraft(await compressPostPhoto(file))
    } catch (photoError) {
      setError(getErrorMessage(photoError, 'Choose a JPG, PNG, or WebP photo.'))
    } finally {
      setIsPreparingPhoto(false)
    }
  }

  return (
    <section className="chat-panel" aria-label="Messages">
      <header className="chat-panel__header">
        <div>
          <p className="account-panel__eyebrow">THEUNIGALLERY</p>
          <h2>{activePeer ? identityName(activePeer) : 'Chat'}</h2>
          {activePeer && identityUsername(activePeer) && (
            <small className="chat-panel__username">{identityUsername(activePeer)}</small>
          )}
        </div>
        {activePeer && (
          <button
            type="button"
            className="chat-panel__back"
            onClick={() => {
              setActivePeer(null)
              setMessages([])
              setError('')
            }}
          >
            INBOX
          </button>
        )}
      </header>

      {!user?.emailVerified ? (
        <EmailVerificationNotice email={user?.email} />
      ) : activePeer ? (
        <>
          <div className="chat-panel__thread" aria-live="polite">
            {isLoading && <p className="chat-panel__empty">Loading messages…</p>}
            {!isLoading && sortedMessages.length === 0 && (
              <p className="chat-panel__empty">Start a conversation with {identityName(activePeer)}.</p>
            )}
            {sortedMessages.map((message) => {
              const isOwnMessage = message.sender?.id === activeIdentityId
              const identity = message.sender || (isOwnMessage ? user.activeIdentity : activePeer)
              return (
                <article
                  className={`chat-message${isOwnMessage ? ' chat-message--own' : ''}`}
                  key={message.id}
                >
                  <Avatar
                    className="chat-avatar"
                    identity={identity}
                    name={identityName(identity)}
                    photoUrl={identity?.photoUrl || identity?.profilePhotoUrl}
                    role={isCreatorIdentity(identity) ? 'creator' : 'student'}
                  />
                  <div className="chat-message__body">
                    <div className="chat-message__meta">
                      <strong>{identityName(identity)}</strong>
                      {identityUsername(identity) && (
                        <small className="chat-panel__username">
                          {identityUsername(identity)}
                        </small>
                      )}
                      <time>{formatTime(message.time)}</time>
                    </div>
                    {message.text && <p>{message.text}</p>}
                    {message.imageUrl && (
                      <img
                        className="chat-message__image"
                        src={message.imageUrl}
                        alt="Photo shared in chat"
                      />
                    )}
                    {!isOwnMessage && (
                      <button
                        className="chat-message__report"
                        onClick={() => setReportedMessageId(message.id)}
                        type="button"
                        aria-label={`Report message from ${identityName(identity)}`}
                      >
                        REPORT
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
          {photoDraft && (
            <div className="chat-panel__photo-preview">
              <img src={photoDraft} alt="Selected photo to send" />
              <button
                aria-label="Remove selected photo"
                onClick={() => setPhotoDraft('')}
                type="button"
              >×</button>
            </div>
          )}
          <form className="chat-panel__composer" onSubmit={sendMessage}>
            <button
              aria-label="Attach a photo"
              className="chat-panel__attach"
              disabled={isPreparingPhoto || isSending}
              onClick={() => photoInputRef.current?.click()}
              type="button"
            >＋</button>
            <input
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(event) => void handlePhotoChange(event)}
              ref={photoInputRef}
              type="file"
            />
            <label className="sr-only" htmlFor="chat-message-input">Message</label>
            <input
              id="chat-message-input"
              maxLength={1000}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Write a message…"
              value={draft}
            />
            <button
              type="submit"
              disabled={(!draft.trim() && !photoDraft) || isSending || isPreparingPhoto}
              aria-busy={isSending}
            >
              {isSending ? '…' : photoDraft && !draft.trim() ? 'PHOTO' : 'SEND'}
            </button>
          </form>
        </>
      ) : (
        <div className="chat-panel__inbox">
          <div className="chat-panel__search">
            <span aria-hidden="true">⌕</span>
            <label className="sr-only" htmlFor="chat-search-input">Search by exact username</label>
            <input
              id="chat-search-input"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search exact username…"
              type="search"
              value={query}
            />
          </div>
          <div className="chat-panel__filters" aria-label="Conversation filters">
            {[
              ['all', 'All'],
              ['creators', 'Creators'],
              ['students', 'Students'],
            ].map(([value, label]) => (
              <button
                aria-pressed={identityFilter === value}
                className={identityFilter === value ? 'is-active' : ''}
                key={value}
                onClick={() => setIdentityFilter(value)}
                type="button"
              >{label}</button>
            ))}
          </div>
          {inboxError && <p className="account-panel__error" role="alert">{inboxError}</p>}
          {threads.length === 0 && !inboxError && (
            <p className="chat-panel__empty">
              No conversations yet. Find someone nearby to start chatting.
              Open Discover, tap a person, and send your first message.
            </p>
          )}
          {threads.length > 0 && visibleThreads.length === 0 && (
            <p className="chat-panel__empty">No conversations match your search. Try a different username.</p>
          )}
          {visibleThreads.map((thread) => (
            <button
              className="chat-thread"
              key={thread.peer.id}
              type="button"
              onClick={() => void loadThread(thread.peer)}
            >
              <Avatar identity={thread.peer} className="chat-avatar" />
              <span className="chat-thread__copy">
                <strong>{identityName(thread.peer)}</strong>
                {identityUsername(thread.peer) && (
                  <small className="chat-panel__username">
                    {identityUsername(thread.peer)}
                  </small>
                )}
                <small>
                  {thread.lastMessage?.text ||
                    (thread.lastMessage?.imageUrl ? 'Photo' : 'Open conversation')}
                </small>
              </span>
              <time>{formatTime(thread.lastMessage?.time)}</time>
            </button>
          ))}
        </div>
      )}

      {error && <p className="account-panel__error chat-panel__feedback" role="alert">{error}</p>}
      {notice && <p className="account-panel__notice chat-panel__feedback" role="status">{notice}</p>}
      {reportedMessageId !== null && (
        <ReportDialog
          targetType="message"
          targetId={reportedMessageId}
          onClose={() => setReportedMessageId(null)}
        />
      )}
    </section>
  )
}
