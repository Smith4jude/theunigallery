import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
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

// WhatsApp-style top reactions, plus extras for the custom emoji picker.
const TOP_REACTIONS = ['😂', '❤️', '👍', '😮', '😢', '🙏']
const EXTRA_REACTIONS = ['🔥', '🎉', '💯', '😍', '😅', '🤔']

function MessageActionButton({
  message,
  isOwnMessage,
  onReply,
  onDelete,
  onDeleteForEveryone,
  onEdit,
  onReport,
  reactions = [],
  onToggleReaction,
  forceOpen = false,
  onClose,
}) {
  const [open, setOpen] = useState(false)
  const [deleteSubmenuOpen, setDeleteSubmenuOpen] = useState(false)
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false)
  const [customEmoji, setCustomEmoji] = useState('')
  useEffect(() => {
    if (forceOpen) setOpen(true)
  }, [forceOpen])

  const closeMenu = () => {
    setOpen(false)
    setDeleteSubmenuOpen(false)
    setEmojiPickerOpen(false)
    setCustomEmoji('')
    if (onClose) onClose()
  }
  const copyMessageText = async () => {
    try {
      await navigator.clipboard.writeText(
        message.text || (message.imageUrl ? 'Photo' : ''),
      )
    } catch {
      // Clipboard unavailable; nothing to do.
    }
  }
  const toggleReaction = (emoji) => {
    if (onToggleReaction) onToggleReaction(emoji)
  }
  const deleteForMe = () => {
    onDelete(message.id)
    closeMenu()
  }
  const deleteForEveryone = () => {
    onDeleteForEveryone(message.id)
    closeMenu()
  }
  return (
    <div className="chat-message__menu-wrap">
      <button
        type="button"
        className="chat-message__menu-button"
        aria-label="Message actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            closeMenu()
          } else {
            setOpen(true)
          }
        }}
      >⋮</button>
      {open && (
        <>
          <div className="chat-message__menu-backdrop" onClick={closeMenu} />
          <div className="chat-message__menu" role="menu">
            {deleteSubmenuOpen ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={deleteForMe}
                >
                  Delete for me
                </button>
                {isOwnMessage && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={deleteForEveryone}
                  >
                    Delete for everyone
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setDeleteSubmenuOpen(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <div className="chat-message__reaction-row">
                  {TOP_REACTIONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className={`chat-message__reaction${reactions.includes(emoji) ? ' chat-message__reaction--active' : ''}`}
                      aria-label={`React with ${emoji}`}
                      onClick={() => {
                        toggleReaction(emoji)
                        closeMenu()
                      }}
                    >{emoji}</button>
                  ))}
                  <button
                    type="button"
                    className="chat-message__reaction-add"
                    aria-label="Add reaction"
                    aria-expanded={emojiPickerOpen}
                    onClick={() => setEmojiPickerOpen((value) => !value)}
                  >+</button>
                </div>
                {emojiPickerOpen && (
                  <div className="chat-message__emoji-picker">
                    <input
                      autoFocus
                      className="chat-message__emoji-input"
                      onChange={(event) => setCustomEmoji(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && customEmoji.trim()) {
                          toggleReaction(customEmoji.trim())
                          closeMenu()
                        }
                      }}
                      placeholder="Custom emoji"
                      value={customEmoji}
                    />
                    {EXTRA_REACTIONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          toggleReaction(emoji)
                          closeMenu()
                        }}
                      >{emoji}</button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu()
                    onReply(message)
                  }}
                >
                  Reply
                </button>
                {isOwnMessage && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      closeMenu()
                      onEdit(message)
                    }}
                  >
                    Edit
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void copyMessageText()
                    closeMenu()
                  }}
                >
                  Copy
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setDeleteSubmenuOpen(true)}
                >
                  Delete
                </button>
                {!isOwnMessage && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      closeMenu()
                      onReport(message.id)
                    }}
                  >
                    Report
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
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

function combineThreads(friendThreads, messageThreads) {
  const seen = new Set()
  return [...friendThreads, ...messageThreads].filter((thread) => {
    const peerId = thread?.peer?.id
    if (!peerId || seen.has(peerId)) return false
    seen.add(peerId)
    return true
  })
}

function upsertThreadMessage(current, peer, message) {
  if (!peer?.id || !message?.id) return current
  const existing = current.find((thread) => thread.peer.id === peer.id)
  if (existing?.lastMessage && Number(message.time) < Number(existing.lastMessage.time)) {
    return current
  }
  const updated = existing
    ? { ...existing, peer: { ...existing.peer, ...peer }, lastMessage: message }
    : { peer, lastMessage: message }
  return [updated, ...current.filter((thread) => thread.peer.id !== peer.id)]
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
  const [replyTarget, setReplyTarget] = useState(null)
  const [editingMessageId, setEditingMessageId] = useState(null)
  const [editDraft, setEditDraft] = useState('')
  const [reportedMessageId, setReportedMessageId] = useState(null)
  // Message id whose action menu was force-opened (e.g. via long-press/context menu).
  const [menuOpenForId, setMenuOpenForId] = useState(null)
  const photoInputRef = useRef(null)
  const messageInputRef = useRef(null)
  const threadRef = useRef(null)
  const touchStartRef = useRef({ x: 0, y: 0 })
  const activePeerRef = useRef(activePeer)
  const hiddenMessageIdsRef = useRef(new Set())
  const activeIdentityId = user?.activeIdentity?.id
  const isCreator = user?.activeIdentity?.type === 'creator'

  function toggleLocalReaction(list, identityId, emoji) {
    const current = Array.isArray(list) ? list : []
    const idNum = Number(identityId)
    const exists = current.some(
      (entry) => Number(entry.identityId) === idNum && entry.emoji === emoji,
    )
    const without = current.filter(
      (entry) => Number(entry.identityId) !== idNum,
    )
    return exists ? without : [...without, { emoji, identityId: idNum }]
  }

  const toggleMessageReaction = useCallback(async (messageId, emoji) => {
    if (!messageId || !emoji || !activeIdentityId) return
    setMessages((current) => current.map((message) => (
      message.id === messageId
        ? { ...message, reactions: toggleLocalReaction(message.reactions, activeIdentityId, emoji) }
        : message
    )))
    try {
      const data = await requestJson(`/messages/${messageId}/reactions`, {
        method: 'PATCH',
        body: JSON.stringify({ emoji }),
      })
      if (data?.message?.id) {
        setMessages((current) => current.map((message) => (
          message.id === data.message.id ? data.message : message
        )))
      }
    } catch (reactionError) {
      setError(getErrorMessage(reactionError, 'Could not update reaction.'))
      if (activePeerRef.current?.id) {
        void refreshThreadRef.current?.(activePeerRef.current)
      }
    }
  }, [activeIdentityId])

  function getMyMessageReactions(message) {
    if (!Array.isArray(message?.reactions) || !activeIdentityId) return []
    return message.reactions
      .filter((entry) => Number(entry.identityId) === Number(activeIdentityId))
      .map((entry) => entry.emoji)
  }

  useEffect(() => {
    activePeerRef.current = activePeer
  }, [activePeer])

  useEffect(() => {
    hiddenMessageIdsRef.current = new Set()
  }, [activeIdentityId])

  // When reply mode activates, focus the input so typing works right away.
  useEffect(() => {
    if (replyTarget && messageInputRef.current) {
      messageInputRef.current.focus()
    }
  }, [replyTarget])

  // Profile friends (from /api/friends) shown at the top of chat inbox, like IG.
  const [profileFriends, setProfileFriends] = useState([])
  useEffect(() => {
    if (!user?.emailVerified) return
    let active = true
    requestJson('/api/friends')
      .then((data) => {
        if (!active) return
        const friends = Array.isArray(data?.friends) ? data.friends : []
        // Show only accepted friends who are not the user themselves
        const friendList = friends
          .filter((f) => f.peerId && f.peerId !== user?.activeIdentity?.id)
          .map((f) => {
            const username = String(f.username || '').replace(/^@/, '')
            return {
              peer: {
                id: f.peerId,
                username,
                name: f.displayName || username,
                photoUrl: null,
                type: 'personal',
              },
              lastMessage: null, // friends have no message until user starts one
            }
          })
        setProfileFriends(friendList)
      })
      .catch(() => setProfileFriends([]))
    return () => { active = false }
  }, [user?.emailVerified, user?.activeIdentity?.id])

  const loadInbox = useCallback(async () => {
    if (!user?.emailVerified) return []
    try {
      const messageThreads = await fetchInboxThreads(isCreator, activeIdentityId)
      // Profile friends shown first (like IG chat shows favorites/conversations top).
      const unique = combineThreads(profileFriends, messageThreads)
      setThreads(unique)
      setInboxError('')
      return unique
    } catch (requestError) {
      setInboxError(getErrorMessage(requestError, 'Could not load your conversations.'))
      return []
    }
  }, [activeIdentityId, isCreator, user?.emailVerified, profileFriends])

  const loadThread = useCallback(async (peer) => {
    if (!peer?.id || !user?.emailVerified) return
    setActivePeer(peer)
    setMessages([])
    setReplyTarget(null)
    setIsLoading(true)
    setError('')
    setNotice('')
    try {
      const threadMessages = await fetchThreadMessages(peer, isCreator)
      setMessages(threadMessages)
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

  const refreshThreadRef = useRef(refreshThread)
  const loadInboxRef = useRef(loadInbox)
  useEffect(() => {
    refreshThreadRef.current = refreshThread
    loadInboxRef.current = loadInbox
  }, [loadInbox, refreshThread])

  useEffect(() => {
    if (!user?.emailVerified) return
    let active = true
    fetchInboxThreads(isCreator, activeIdentityId)
      .then((messageThreads) => {
        if (!active) return
        setThreads(combineThreads(profileFriends, messageThreads))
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
  }, [activeIdentityId, isCreator, profileFriends, user?.emailVerified])

  useEffect(() => {
    if (!user?.emailVerified || !activeIdentityId) return undefined
    const socket = io({ withCredentials: true })
    let hasConnected = false
    socket.on('chat:message', (payload) => {
      const message = payload?.message
      if (!message?.id || hiddenMessageIdsRef.current.has(message.id)) return
      const peer = message.sender?.id === activeIdentityId
        ? message.recipient
        : message.sender
      if (peer?.id && activePeerRef.current?.id === peer.id) {
        setMessages((current) => (
          current.some((item) => item.id === message.id)
            ? current.map((item) => (item.id === message.id ? message : item))
            : [...current, message]
        ))
      }
      setThreads((current) => upsertThreadMessage(current, peer, message))
    })
    socket.on('chat:hidden', (payload) => {
      const id = payload?.id
      if (!id || Number(payload.identityId) !== Number(activeIdentityId)) return
      hiddenMessageIdsRef.current.add(id)
      setMessages((current) => current.filter((m) => m.id !== id))
    })
    socket.on('chat:delete', (payload) => {
      const id = payload?.id
      if (!id) return
      setMessages((current) => current.filter((m) => m.id !== id))
      setThreads((current) =>
        current.map((t) => ({
          ...t,
          lastMessage: t.lastMessage?.id === id ? null : t.lastMessage,
        })),
      )
    })
    socket.on('connect', () => {
      if (!hasConnected) {
        hasConnected = true
        return
      }
      void loadInboxRef.current?.()
      if (activePeerRef.current?.id) {
        void refreshThreadRef.current?.(activePeerRef.current)
      }
    })
    return () => {
      socket.disconnect()
    }
  }, [activeIdentityId, user?.emailVerified])

  useEffect(() => {
    if (!notice) return undefined
    const timeoutId = window.setTimeout(() => setNotice(''), 2600)
    return () => window.clearTimeout(timeoutId)
  }, [notice])

  useEffect(() => {
    if (!user?.emailVerified) return undefined
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadInbox()
    }, 20000)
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
    }, 20000)
    return () => window.clearInterval(intervalId)
  }, [activePeer, refreshThread, user?.emailVerified])

  const sortedMessages = useMemo(
    () => [...messages].sort((left, right) => Number(left.time) - Number(right.time)),
    [messages],
  )
  const lastMessageId = sortedMessages[sortedMessages.length - 1]?.id
  useEffect(() => {
    const thread = threadRef.current
    if (!thread) return
    thread.scrollTop = thread.scrollHeight
  }, [activePeer?.id, isLoading, lastMessageId])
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
    if (editingMessageId) {
      const text = editDraft.trim()
      if (!text || text.length > 1000) return
      try {
        const data = await requestJson(`/messages/${editingMessageId}/edit`, {
          method: 'PATCH',
          body: JSON.stringify({ text }),
        })
        if (!data?.ok || !data.message?.id) {
          throw new Error('The server returned an invalid edit response.')
        }
        const edited = data.message
        setMessages((current) => current.map((message) => (
          message.id === edited.id ? edited : message
        )))
        setEditingMessageId(null)
        setEditDraft('')
        setNotice('Message edited.')
        return
      } catch (editError) {
        setError(getErrorMessage(editError, 'Could not edit your message.'))
        return
      }
    }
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
          ...(replyTarget ? { replyToId: replyTarget.id } : {}),
        }),
      })
      if (!data?.message?.id) throw new Error('The server returned an invalid message.')
      const sentMessage = data.message
      setMessages((current) => (
        current.some((message) => message.id === sentMessage.id)
          ? current
          : [...current, sentMessage]
      ))
      setThreads((current) => upsertThreadMessage(current, activePeer, sentMessage))
      setDraft('')
      setPhotoDraft('')
      setReplyTarget(null)
      setNotice('Message sent.')
    } catch (sendError) {
      setError(getErrorMessage(sendError, 'Could not send your message.'))
    } finally {
      setIsSending(false)
    }
  }

  async function deleteOwnMessage(messageId) {
    let removedSnapshot = null
    hiddenMessageIdsRef.current.add(messageId)
    setMessages((current) => {
      removedSnapshot = current.find((message) => message.id === messageId) || null
      return current.filter((message) => message.id !== messageId)
    })
    try {
      const data = await requestJson(`/messages/${messageId}/delete-for-me`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      if (!data?.ok) throw new Error('Delete failed.')
      setNotice('Message deleted for you.')
    } catch (deleteError) {
      hiddenMessageIdsRef.current.delete(messageId)
      if (removedSnapshot) {
        const snapshot = removedSnapshot
        setMessages((current) => (
          current.some((m) => m.id === snapshot.id) ? current : [...current, snapshot]
        ))
      }
      setError(getErrorMessage(deleteError, 'Could not delete message.'))
    }
  }

  async function deleteForEveryone(messageId) {
    try {
      const data = await requestJson(`/messages/${messageId}`, {
        method: 'DELETE',
      })
      if (!data?.ok) {
        throw new Error('Delete failed.')
      }
      // Server broadcasts the deletion; local optimistic remove keeps UI snappy.
      setMessages((current) => current.filter((message) => message.id !== messageId))
      setNotice('Message deleted for everyone.')
    } catch (deleteError) {
      setError(getErrorMessage(deleteError, 'Could not delete message.'))
    }
  }

  async function startEdit(message) {
    setEditingMessageId(message.id)
    setEditDraft(message.text || '')
    setReplyTarget(null)
  }

  const SWIPE_THRESHOLD = 50

  function handleTouchStart(event) {
    touchStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY }
  }

  function handleTouchEnd(message, event) {
    const end = { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }
    const dx = end.x - touchStartRef.current.x
    const dy = end.y - touchStartRef.current.y
    // Swipe right, mostly horizontal → set this message as the reply target
    if (dx > SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
      setReplyTarget(message)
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

  const isThreadView = Boolean(user?.emailVerified && activePeer)

  return (
    <section
      className={`chat-panel${isThreadView ? ' chat-panel--thread' : ''}`}
      aria-label="Messages"
    >
      <header className={`chat-panel__header${activePeer ? ' chat-panel__header--thread' : ''}`}>
        {activePeer ? (
          <>
            <button
              type="button"
              className="chat-panel__back"
              aria-label="Back to inbox"
              onClick={() => {
                setActivePeer(null)
                setMessages([])
                setError('')
                setNotice('')
                setReplyTarget(null)
              }}
            >
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path
                  d="M15 5l-7 7 7 7"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2.4"
                />
              </svg>
            </button>
            <Avatar
              className="chat-avatar chat-panel__peer-avatar"
              identity={activePeer}
              name={identityName(activePeer)}
              photoUrl={activePeer?.photoUrl || activePeer?.profilePhotoUrl}
              role={isCreatorIdentity(activePeer) ? 'creator' : 'student'}
            />
            <div className="chat-panel__peer">
              <h2>{identityName(activePeer)}</h2>
              {identityUsername(activePeer) && (
                <small className="chat-panel__username">{identityUsername(activePeer)}</small>
              )}
            </div>
          </>
        ) : (
          <div>
            <p className="account-panel__eyebrow">THEUNIGALLERY</p>
            <h2>Chats</h2>
          </div>
        )}
      </header>

      {!user?.emailVerified ? (
        <EmailVerificationNotice email={user?.email} />
      ) : activePeer ? (
        <>
          <div className="chat-panel__thread" aria-live="polite" ref={threadRef}>
            {isLoading && <p className="chat-panel__empty">Loading messages…</p>}
            {!isLoading && sortedMessages.length === 0 && (
              <p className="chat-panel__empty">Start a conversation with {identityName(activePeer)}.</p>
            )}
            {sortedMessages.map((message, index) => {
              const isOwnMessage = message.sender?.id === activeIdentityId
              const identity = message.sender || (isOwnMessage ? user.activeIdentity : activePeer)
              const nextMessage = sortedMessages[index + 1]
              const isTail = !nextMessage || nextMessage.sender?.id !== message.sender?.id
              const reactionGroups = []
              for (const entry of (Array.isArray(message.reactions) ? message.reactions : [])) {
                let group = reactionGroups.find((g) => g.emoji === entry.emoji)
                if (!group) {
                  group = { emoji: entry.emoji, count: 0, mine: false }
                  reactionGroups.push(group)
                }
                group.count += 1
                if (Number(entry.identityId) === Number(activeIdentityId)) group.mine = true
              }
              return (
                <article
                  className={`chat-message${isOwnMessage ? ' chat-message--own' : ''}${isTail ? ' chat-message--tail' : ''}`}
                  key={message.id}
                  onTouchStart={handleTouchStart}
                  onTouchEnd={(event) => handleTouchEnd(message, event)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setMenuOpenForId(message.id)
                  }}
                >
                  <span className="sr-only">
                    {isOwnMessage ? 'You' : identityName(identity)}:
                  </span>
                  <div className="chat-message__body">
                    {message.replyTo && (
                      <div className={`chat-message__quote${isOwnMessage ? ' chat-message__quote--own' : ''}`}>
                        <div className="chat-message__quote-meta">
                          <strong>{identityName(message.replyTo.sender)}</strong>
                          <time>{formatTime(message.replyTo.time)}</time>
                        </div>
                        <p className="chat-message__quote-text">
                          {message.replyTo.text || (message.replyTo.imageUrl ? '📷 Photo' : '')}
                        </p>
                      </div>
                    )}
                    {message.text && <p className="chat-message__text">{message.text}</p>}
                    {message.imageUrl && (
                      <img
                        className="chat-message__image"
                        src={message.imageUrl}
                        alt="Photo shared in chat"
                      />
                    )}
                    <div className="chat-message__meta">
                      <time>{formatTime(message.time)}</time>
                      {isOwnMessage && (
                        <span className="chat-message__ticks" aria-hidden="true">✓</span>
                      )}
                    </div>
                    {reactionGroups.length > 0 && (
                      <div className="chat-message__reactions">
                        {reactionGroups.map((group) => (
                          <button
                            key={group.emoji}
                            type="button"
                            className={`chat-message__reaction-chip${group.mine ? ' chat-message__reaction-chip--active' : ''}`}
                            aria-label={`React with ${group.emoji}`}
                            onClick={() => toggleMessageReaction(message.id, group.emoji)}
                          >
                            <span>{group.emoji}</span>
                            {group.count > 1 && <span className="chat-message__reaction-count">{group.count}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className={`chat-message__actions${isOwnMessage ? ' chat-message__actions--own' : ''}`}>
                    <MessageActionButton
                      message={message}
                      isOwnMessage={isOwnMessage}
                      onReply={() => setReplyTarget(message)}
                      onDelete={(messageId) => deleteOwnMessage(messageId)}
                      onDeleteForEveryone={(messageId) => deleteForEveryone(messageId)}
                      onEdit={() => startEdit(message)}
                      onReport={() => setReportedMessageId(message.id)}
                      reactions={getMyMessageReactions(message)}
                      onToggleReaction={(emoji) => { void toggleMessageReaction(message.id, emoji) }}
                      forceOpen={menuOpenForId === message.id}
                      onClose={() => setMenuOpenForId(null)}
                    />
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
          {replyTarget && (
            <div className="chat-panel__reply-bar">
              <span className="chat-panel__reply-bar-text">
                {identityName(replyTarget.sender)}: {replyTarget.text || (replyTarget.imageUrl ? '📷 Photo' : '')}
              </span>
              <button
                aria-label="Cancel reply"
                onClick={() => setReplyTarget(null)}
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
            >
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path
                  d="M20.5 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.9-8.9a3.4 3.4 0 0 1 4.8 4.8l-8.9 8.9a1.8 1.8 0 0 1-2.5-2.5l8.1-8.1"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.9"
                />
              </svg>
            </button>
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
              type="text"
              maxLength={1000}
              ref={messageInputRef}
              onChange={(event) => {
                if (editingMessageId) {
                  setEditDraft(event.target.value)
                } else {
                  setDraft(event.target.value)
                }
              }}
              placeholder={editingMessageId ? 'Edit message…' : 'Message'}
              value={editingMessageId ? editDraft : draft}
            />
            <button
              className="chat-panel__send"
              type="submit"
              disabled={((editingMessageId && !editDraft.trim()) ||
                (!editingMessageId && (!draft.trim() && !photoDraft))) ||
                isSending || isPreparingPhoto}
              aria-busy={isSending}
              aria-label={isSending
                ? 'Sending message'
                : editingMessageId
                  ? 'Save edit'
                  : photoDraft && !draft.trim() ? 'Send photo' : 'Send message'}
            >
              {isSending ? (
                <span className="chat-panel__send-glyph" aria-hidden="true">…</span>
              ) : editingMessageId ? (
                <span className="chat-panel__send-glyph" aria-hidden="true">✓</span>
              ) : (
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                  <path
                    d="M4 12l16-8-6 16-3.2-6.8L4 12z"
                    fill="currentColor"
                  />
                </svg>
              )}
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
              {profileFriends.length > 0
                ? `Start a conversation with one of ${profileFriends.length} friend${profileFriends.length !== 1 ? 's' : ''}.`
                : `No conversations yet. Find someone nearby to start chatting. Open Discover, tap a person, and send your first message.`}
            </p>
          )}
          {threads.length > 0 && visibleThreads.length === 0 && (
            <p className="chat-panel__empty">No conversations match your search. Try a different username.</p>
          )}
          {visibleThreads.map((thread) => {
            const isFriendThread = profileFriends.some((pf) => pf.peer.id === thread.peer.id)
            const lastMessage = thread.lastMessage
            const lastIsOwn = Boolean(lastMessage && activeIdentityId &&
              lastMessage.sender?.id === activeIdentityId)
            const preview = lastMessage
              ? lastIsOwn
                ? `You: ${lastMessage.text || (lastMessage.imageUrl ? '📷 Photo' : 'Photo')}`
                : lastMessage.text || (lastMessage.imageUrl ? '📷 Photo' : 'Photo')
              : (identityUsername(thread.peer) || '')
            return (
              <button
                className={`chat-thread${isFriendThread ? ' is-friend' : ''}`}
                key={thread.peer.id}
                type="button"
                onClick={() => void loadThread(thread.peer)}
              >
                <Avatar identity={thread.peer} className="chat-avatar" />
                <span className="chat-thread__copy">
                  <span className="chat-thread__top">
                    <strong>{identityName(thread.peer)}</strong>
                    {isFriendThread && (
                      <span className="chat-thread__friend-badge">Friend</span>
                    )}
                  </span>
                  <small className="chat-thread__preview">
                    {lastMessage ? preview : (identityUsername(thread.peer) || 'Open conversation')}
                  </small>
                </span>
                {lastMessage && <time>{formatTime(lastMessage.time)}</time>}
              </button>
            )
          })}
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
