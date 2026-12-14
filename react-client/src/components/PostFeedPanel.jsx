import { useEffect, useMemo, useRef, useState } from 'react'
import { requestJson } from '../lib/api.js'
import { compressPostPhoto } from '../photographerImageCompression.js'
import Avatar from './Avatar.jsx'
import FaceMatchConsentDialog from './FaceMatchConsentDialog.jsx'
import BottomSheet from './BottomSheet.jsx'
import ReportDialog from './ReportDialog.jsx'
import './PostFeedPanel.css'

// One filter strip for Discover. Content tabs (For you, Nearby, Events,
// Polls) and profile-role filters (Creators, Students) share the strip:
// Creators/Students show photo posts from that role, the rest show their
// content type across all roles.
const discoverFilters = [
  { id: 'for-you', label: 'For you', tab: 'for-you', role: 'all' },
  { id: 'nearby', label: 'Nearby', tab: 'nearby', role: 'all' },
  { id: 'creators', label: 'Creators', tab: 'for-you', role: 'creator' },
  { id: 'students', label: 'Students', tab: 'for-you', role: 'student' },
  { id: 'events', label: 'Events', tab: 'events', role: 'all' },
  { id: 'polls', label: 'Polls', tab: 'polls', role: 'all' },
]

function displayName(identity) {
  return identity?.businessName || identity?.name || 'Gallery member'
}

function usernameLabel(identity) {
  return identity?.username ? `@${identity.username}` : ''
}

function formatPostDate(value) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

export default function PostFeedPanel({
  user,
  onCreatePost,
  refreshTrigger = 0,
}) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [reportedPostId, setReportedPostId] = useState(null)
  const [reportedComment, setReportedComment] = useState(null)
  const [pendingAction, setPendingAction] = useState('')
  const [actionError, setActionError] = useState('')
  const [commentsByPost, setCommentsByPost] = useState({})
  const [commentOpenPostId, setCommentOpenPostId] = useState(null)
  const [commentsLoadingPostId, setCommentsLoadingPostId] = useState(null)
  const [query, setQuery] = useState('')
  const [activeTab, setActiveTab] = useState('for-you')
  const [roleFilter, setRoleFilter] = useState('all')
  const [loadedRoleFilter, setLoadedRoleFilter] = useState(null)
  const [isFindPhotosOpen, setIsFindPhotosOpen] = useState(false)
  const [isFaceConsentOpen, setIsFaceConsentOpen] = useState(false)
  const [faceMatchOptIn, setFaceMatchOptIn] = useState(user?.faceMatchOptIn === true)
  const [isEnablingFaceMatch, setIsEnablingFaceMatch] = useState(false)
  const [isDeletingFaceData, setIsDeletingFaceData] = useState(false)
  const [reportedPhotoFileName, setReportedPhotoFileName] = useState(null)
  const [matchCreatorId, setMatchCreatorId] = useState('')
  const [matchSelfie, setMatchSelfie] = useState('')
  const [matchConsent, setMatchConsent] = useState(false)
  const [isMatching, setIsMatching] = useState(false)
  const [matchError, setMatchError] = useState('')
  const [matchResults, setMatchResults] = useState(null)
  const [matchScannedCount, setMatchScannedCount] = useState(0)
  const [isFaceConsentClosing, setIsFaceConsentClosing] = useState(false)
  const [faceMatchNotice, setFaceMatchNotice] = useState('')
  const discoverFilterRefs = useRef([])
  const feedListRef = useRef(null)
  const commentsListRef = useRef(null)
  const touchStartYRef = useRef(null)

  const visibleItems = useMemo(() => {
    if (loadedRoleFilter !== roleFilter) return []
    const normalizedQuery = query.trim().toLocaleLowerCase()
    return items.filter((item) => {
      const matchesType = (activeTab === 'for-you' && item.type === 'photo') ||
        (activeTab === 'events' && item.type === 'event') ||
        (activeTab === 'polls' && item.type === 'poll')
      const searchableText = typeof item.caption === 'string'
        ? item.caption.toLocaleLowerCase()
        : ''
      const matchesUsername =
        item.identity?.username?.trim().toLocaleLowerCase() === normalizedQuery
      return matchesType && (
        !normalizedQuery || searchableText.includes(normalizedQuery) || matchesUsername
      )
    })
  }, [activeTab, items, loadedRoleFilter, query, roleFilter])
  const isFeedLoading = isLoading ||
    (loadedRoleFilter !== roleFilter && !error)
  const activeCommentItem = items.find((item) =>
    item.type === 'photo' && item.id === commentOpenPostId)
  const matchCreators = useMemo(() => {
    const unique = new Map()
    for (const item of items) {
      if (item.type === 'photo' && item.identity?.businessName &&
          Number.isSafeInteger(item.identity.id)) {
        unique.set(item.identity.id, item.identity)
      }
    }
    return [...unique.values()]
  }, [items])

  const openComments = commentOpenPostId ? commentsByPost[commentOpenPostId] : null

  // Keep the newest comment in view, like a chat thread: on open and after a
  // new comment is posted the list lands at the bottom instead of the top.
  useEffect(() => {
    if (!commentOpenPostId) return
    const list = commentsListRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
  }, [commentOpenPostId, openComments?.length])

  function refreshPosts() {
    if (isFeedLoading || isRefreshing) return
    setIsRefreshing(true)
    if (error) {
      // Retry after a failed load: re-enter the same skeleton loading
      // state as the initial feed load.
      setError('')
      setIsLoading(true)
    }
    setRefreshKey((key) => key + 1)
  }

  function selectDiscoverFilter(filter, index) {
    setError('')
    setRoleFilter(filter.role)
    setActiveTab(filter.tab)
    discoverFilterRefs.current[index]?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    })
  }

  function handleFeedTouchStart(event) {
    touchStartYRef.current = feedListRef.current?.scrollTop === 0 &&
      event.touches.length === 1 && !isFeedLoading && !isRefreshing
      ? event.touches[0].clientY
      : null
  }

  function handleFeedTouchEnd(event) {
    const startY = touchStartYRef.current
    touchStartYRef.current = null
    if (startY !== null && event.changedTouches[0] &&
        event.changedTouches[0].clientY - startY >= 64) {
      refreshPosts()
    }
  }

  useEffect(() => {
    let active = true
    requestJson(`/api/feed?role=${roleFilter}`)
      .then((data) => {
        if (!active) return
        if (!Array.isArray(data.items)) throw new Error('The feed response was invalid.')
        setItems(data.items)
        setLoadedRoleFilter(roleFilter)
        setError('')
        setIsLoading(false)
        setIsRefreshing(false)
      })
      .catch((requestError) => {
        if (!active) return
        setError(requestError instanceof Error
          ? requestError.message
          : 'Could not load posts.')
        setIsLoading(false)
        setIsRefreshing(false)
      })
    return () => {
      active = false
    }
  }, [refreshKey, refreshTrigger, roleFilter])

  async function updateRsvp(item) {
    setActionError('')
    setPendingAction(`event-${item.id}`)
    try {
      await requestJson(`/api/events/${item.id}/rsvp`, {
        method: 'POST',
        body: JSON.stringify({ going: !item.viewerGoing }),
      })
      refreshPosts()
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not update your RSVP.')
    } finally {
      setPendingAction('')
    }
  }

  async function castVote(poll, optionId) {
    setActionError('')
    setPendingAction(`poll-${poll.id}`)
    try {
      await requestJson(`/api/polls/${poll.id}/votes`, {
        method: 'POST',
        body: JSON.stringify({ optionId }),
      })
      refreshPosts()
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not submit your vote.')
    } finally {
      setPendingAction('')
    }
  }

  async function toggleLike(item) {
    const liked = !item.viewerLiked
    const action = `like-${item.id}`
    setActionError('')
    setPendingAction(action)
    try {
      const result = await requestJson(`/api/posts/${item.id}/likes`, {
        method: liked ? 'POST' : 'DELETE',
      })
      if (typeof result.likeCount !== 'number') {
        throw new Error('The like response was invalid.')
      }
      setItems((current) => current.map((entry) =>
        entry.type === 'photo' && entry.id === item.id
          ? { ...entry, likeCount: result.likeCount, viewerLiked: liked }
          : entry))
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not update your like.')
    } finally {
      setPendingAction('')
    }
  }

  async function toggleComments(item) {
    if (commentOpenPostId === item.id) {
      setCommentOpenPostId(null)
      return
    }
    setCommentOpenPostId(item.id)

    // Refetch every time the sheet opens so comments written by other people
    // appear without a page reload. The cached thread stays on screen while
    // the fresh copy loads.
    setActionError('')
    setCommentsLoadingPostId(item.id)
    try {
      const result = await requestJson(`/api/posts/${item.id}/comments`)
      if (!Array.isArray(result.comments)) {
        throw new Error('The comments response was invalid.')
      }
      setCommentsByPost((current) => ({ ...current, [item.id]: result.comments }))
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not load comments.')
    } finally {
      setCommentsLoadingPostId(null)
    }
  }

  async function createComment(event, item) {
    event.preventDefault()
    const form = event.currentTarget
    const formData = new FormData(form)
    const body = String(formData.get('body') || '').trim()
    if (!body) return

    setActionError('')
    setPendingAction(`comment-${item.id}`)
    try {
      const result = await requestJson(`/api/posts/${item.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      })
      if (!result.comment || typeof result.comment.id !== 'number') {
        throw new Error('The comment response was invalid.')
      }
      setCommentsByPost((current) => ({
        ...current,
        [item.id]: [...(current[item.id] || []), result.comment],
      }))
      setItems((current) => current.map((entry) =>
        entry.type === 'photo' && entry.id === item.id
          ? { ...entry, commentCount: entry.commentCount + 1 }
          : entry))
      form.reset()
      const field = form.querySelector('textarea')
      if (field) field.style.height = ''
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not add your comment.')
    } finally {
      setPendingAction('')
    }
  }

  async function deleteComment(item, comment) {
    setActionError('')
    setPendingAction(`delete-comment-${comment.id}`)
    try {
      await requestJson(`/api/posts/${item.id}/comments/${comment.id}`, {
        method: 'DELETE',
      })
      setCommentsByPost((current) => ({
        ...current,
        [item.id]: (current[item.id] || []).filter((entry) => entry.id !== comment.id),
      }))
      setItems((current) => current.map((entry) =>
        entry.type === 'photo' && entry.id === item.id
          ? { ...entry, commentCount: Math.max(0, entry.commentCount - 1) }
          : entry))
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not delete the comment.')
    } finally {
      setPendingAction('')
    }
  }

  function openFindPhotos() {
    setMatchError('')
    setMatchResults(null)
    setMatchSelfie('')
    setMatchConsent(false)
    setMatchScannedCount(0)
    setIsFaceConsentClosing(false)
    setMatchCreatorId((current) =>
      current || (matchCreators[0] ? String(matchCreators[0].id) : ''))
    setIsFindPhotosOpen(true)
  }

  useEffect(() => {
    if (!faceMatchNotice) return undefined
    const timer = window.setTimeout(() => setFaceMatchNotice(''), 5000)
    return () => window.clearTimeout(timer)
  }, [faceMatchNotice])

  function closeFaceConsent() {
    if (isFaceConsentClosing) return
    setIsFaceConsentClosing(true)
    window.setTimeout(() => {
      setIsFaceConsentOpen(false)
      setIsFaceConsentClosing(false)
    }, 150)
  }

  async function enableFaceMatch() {
    setMatchError('')
    setIsEnablingFaceMatch(true)
    try {
      const data = await requestJson('/api/settings/privacy', {
        method: 'POST',
        body: JSON.stringify({ faceMatchOptIn: true }),
      })
      setFaceMatchOptIn(data.faceMatchOptIn === true)
      if (data.faceMatchOptIn === true) {
        setFaceMatchNotice('Find My Photos is on. Add a selfie to scan.')
      }
      return data.faceMatchOptIn === true
    } catch (requestError) {
      setMatchError(requestError instanceof Error
        ? requestError.message
        : 'Could not turn on Find My Photos.')
      return false
    } finally {
      setIsEnablingFaceMatch(false)
    }
  }

  async function deleteFaceData() {
    setMatchError('')
    setIsDeletingFaceData(true)
    try {
      await requestJson('/api/settings/face-data/delete', { method: 'POST' })
      setFaceMatchOptIn(false)
      setMatchSelfie('')
      setMatchResults(null)
    } catch (requestError) {
      setMatchError(requestError instanceof Error
        ? requestError.message
        : 'Could not delete your face data.')
    } finally {
      setIsDeletingFaceData(false)
    }
  }

  function markPhotoNotMe(fileName) {
    setMatchResults((current) =>
      (current || []).filter((result) => result.fileName !== fileName))
  }

  async function handleSelfieChange(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setMatchError('')
    try {
      setMatchSelfie(await compressPostPhoto(file))
    } catch (compressionError) {
      setMatchSelfie('')
      setMatchError(compressionError instanceof Error
        ? compressionError.message
        : 'Could not read that photo.')
    }
  }

  async function scanForPhotos(event) {
    event.preventDefault()
    setMatchError('')
    const creatorId = Number(matchCreatorId)
    if (!Number.isSafeInteger(creatorId) || creatorId <= 0) {
      setMatchError('Choose a photographer to search.')
      return
    }
    if (!matchSelfie) {
      setMatchError('Add a selfie first.')
      return
    }
    if (!matchConsent) {
      setMatchError('Agree to the photo match before scanning.')
      return
    }
    setIsMatching(true)
    setMatchResults(null)
    try {
      const data = await requestJson('/match-photo', {
        method: 'POST',
        body: JSON.stringify({
          creatorId,
          referenceImage: matchSelfie,
          consent: true,
        }),
      })
      const normalizedResults = (Array.isArray(data.results) && data.results.length > 0
        ? data.results
        : (Array.isArray(data.matches) ? data.matches : []))
        .map((result) => (typeof result === 'string'
          ? {
              fileName: result,
              imageUrl: `/uploads/${encodeURIComponent(result)}`,
              creatorId,
            }
          : result))
        .filter((result) => result && typeof result.fileName === 'string')
      setMatchResults(normalizedResults)
      setMatchScannedCount(Number.isInteger(data.scannedCount)
        ? data.scannedCount
        : 0)
    } catch (requestError) {
      const message = requestError instanceof Error
        ? requestError.message
        : 'Could not search this gallery.'
      if (/Turn on Find my photos/.test(message)) setFaceMatchOptIn(false)
      setMatchError(message)
    } finally {
      setIsMatching(false)
    }
  }

  return (
    <section className="post-feed" aria-label="Discover">
      <header className="post-feed__header">
        <div>
          <p>THEUNIGALLERY</p>
          <h2>Discover</h2>
        </div>
      </header>
      <div className="post-feed__search-row">
        <label className="post-feed__search">
          <span aria-hidden="true">⌕</span>
          <span className="sr-only">Search posts or an exact username</span>
          <input
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search posts or exact username…"
            type="search"
            value={query}
          />
        </label>
        <button
          className="post-feed__find-photos"
          onClick={openFindPhotos}
          type="button"
        >
          <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 24 24" width="16">
            <path
              d="M4 8.5h3l1.5-2h7l1.5 2h3A1.5 1.5 0 0 1 21.5 10v9A1.5 1.5 0 0 1 20 20.5H4A1.5 1.5 0 0 1 2.5 19v-9A1.5 1.5 0 0 1 4 8.5Z"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
            />
            <circle cx="12" cy="14" r="4" stroke="currentColor" strokeWidth="2" />
            <path
              d="M19 2.5l.8 2.2 2.2.8-2.2.8L19 8.5l-.8-2.2-2.2-.8 2.2-.8L19 2.5Z"
              fill="currentColor"
            />
          </svg>
          Find My Photos
        </button>
      </div>
      <div className="post-feed__filter-strip" role="group" aria-label="Discover filters">
        {discoverFilters.map((filter, index) => {
          const isActive = activeTab === filter.tab && roleFilter === filter.role
          return (
            <button
              aria-pressed={isActive}
              className={isActive ? 'is-active' : ''}
              key={filter.id}
              onClick={() => selectDiscoverFilter(filter, index)}
              ref={(element) => { discoverFilterRefs.current[index] = element }}
              type="button"
            >
              {filter.label}
            </button>
          )
        })}
      </div>
      <div
        aria-label="Discover results"
        className="post-feed__list"
        id="post-feed__panel"
        onTouchEnd={handleFeedTouchEnd}
        onTouchStart={handleFeedTouchStart}
        ref={feedListRef}
        tabIndex={0}
      >
        {isRefreshing && !isFeedLoading && (
          <p className="post-feed__refresh-status" role="status">Refreshing posts…</p>
        )}
        {isFeedLoading && (
          <>
            <div className="post-feed__skeletons" aria-hidden="true">
              {[0, 1, 2].map((index) => (
                <div className="post-feed__skeleton" key={index}>
                  <span className="post-feed__skeleton-head">
                    <span className="post-feed__skeleton-avatar" />
                    <span className="post-feed__skeleton-lines">
                      <span />
                      <span />
                    </span>
                  </span>
                  <span className="post-feed__skeleton-photo" />
                  <span className="post-feed__skeleton-actions">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="post-feed__skeleton-caption" />
                </div>
              ))}
            </div>
            <p className="post-feed__state" role="status">Loading posts…</p>
          </>
        )}
        {error && (
          <div className="post-feed__error-wrap">
            <p className="post-feed__error" role="alert">{error}</p>
            <button
              className="post-feed__create"
              disabled={isRefreshing}
              onClick={refreshPosts}
              type="button"
            >
              {isRefreshing ? 'RETRYING…' : 'RETRY'}
            </button>
          </div>
        )}
        {actionError && <p className="post-feed__error" role="alert">{actionError}</p>}
        {!isFeedLoading && !error && activeTab === 'nearby' && (
          <p className="post-feed__state">Nearby posts aren&apos;t available yet. Posts from people near you will appear here.</p>
        )}
        {!isFeedLoading && !error && activeTab === 'for-you' &&
          visibleItems.length === 0 && !query.trim() && (
            <div className="post-feed__empty">
              <p className="post-feed__state">No posts yet. Be the first to share!</p>
              <button
                className="post-feed__create"
                onClick={() => onCreatePost('photo')}
                type="button"
              >Create a post</button>
            </div>
          )}
        {!isFeedLoading && !error && activeTab === 'events' && visibleItems.length === 0 && (
          <p className="post-feed__state">
            {query.trim() ? 'No events match your search. Try a different search.' : 'No events yet. Events near you will appear here.'}
          </p>
        )}
        {!isFeedLoading && !error && activeTab === 'polls' && visibleItems.length === 0 && (
          <p className="post-feed__state">
            {query.trim() ? 'No polls match your search. Try a different search.' : 'No polls yet. Polls near you will appear here.'}
          </p>
        )}
        {!isFeedLoading && !error && activeTab === 'for-you' &&
          visibleItems.length === 0 && query.trim() && (
            <p className="post-feed__state">No posts match your search.</p>
          )}
        {visibleItems.map((item) => (
          <article className="post-card" key={`${item.type}:${item.id}`}>
            <header className="post-card__author">
              <Avatar identity={item.identity} className="post-feed__avatar" />
              <div>
                <strong>{displayName(item.identity)}</strong>
                {usernameLabel(item.identity) && (
                  <small className="post-card__username">{usernameLabel(item.identity)}</small>
                )}
                {item.identity?.category && <span>{item.identity.category}</span>}
              </div>
              <time>{formatPostDate(item.createdAt)}</time>
            </header>
            {item.type === 'photo' && (
              <>
                <img
                  className="post-card__photo"
                  src={item.photoUrl}
                  alt="Shared post"
                  loading="lazy"
                />
                {item.caption && (
                  <p className="post-card__caption">
                    {item.identity?.username && (
                      <strong>@{item.identity.username}</strong>
                    )}{' '}
                    {item.caption}
                  </p>
                )}
                <div className="post-card__engagement">
                  <div className="post-card__actions">
                    <button
                      aria-label={`${item.viewerLiked ? 'Unlike' : 'Like'} post by ${displayName(item.identity)}; ${item.likeCount} ${item.likeCount === 1 ? 'like' : 'likes'}`}
                      aria-pressed={item.viewerLiked}
                      className={`post-card__action${item.viewerLiked ? ' is-liked' : ''}`}
                      disabled={!user?.emailVerified || pendingAction === `like-${item.id}`}
                      onClick={() => void toggleLike(item)}
                      type="button"
                    >
                      <svg aria-hidden="true" fill="none" height="26" viewBox="0 0 24 24" width="26">
                        <path
                          d="M12 20.4S4.6 15.9 4.6 10.6A4.3 4.3 0 0 1 12 7.7a4.3 4.3 0 0 1 7.4 2.9c0 5.3-7.4 9.8-7.4 9.8Z"
                          fill={item.viewerLiked ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="1.9"
                        />
                      </svg>
                      <span className="post-card__action-count">{item.likeCount}</span>
                    </button>
                    <button
                      aria-expanded={commentOpenPostId === item.id}
                      aria-label={`Comments on post by ${displayName(item.identity)}; ${item.commentCount} ${item.commentCount === 1 ? 'comment' : 'comments'}`}
                      className="post-card__action"
                      onClick={() => void toggleComments(item)}
                      type="button"
                    >
                      <svg aria-hidden="true" fill="none" height="26" viewBox="0 0 24 24" width="26">
                        <path
                          d="M20.6 11.6a8.1 8.1 0 0 1-8.4 8 8.6 8.6 0 0 1-3.4-.7L4 20.4l1.5-4.3a7.7 7.7 0 0 1-1.4-4.5 8.1 8.1 0 0 1 8.4-8 8.1 8.1 0 0 1 8.1 8Z"
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="1.9"
                        />
                      </svg>
                      <span className="post-card__action-count">{item.commentCount}</span>
                    </button>
                    {item.identity?.id !== user?.activeIdentity?.id && (
                      <button
                        aria-label="Report post"
                        className="post-card__report"
                        onClick={() => setReportedPostId(item.id)}
                        type="button"
                      >
                        <svg aria-hidden="true" fill="none" height="22" viewBox="0 0 24 24" width="22">
                          <path
                            d="M6 21V4m0 .5h10.2l-1.7 3.4 1.7 3.4H6"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="1.9"
                          />
                        </svg>
                      </button>
                    )}
                  </div>
                  <button
                    className="post-card__comments-link"
                    onClick={() => void toggleComments(item)}
                    type="button"
                  >
                    {item.commentCount === 0
                      ? 'Add a comment…'
                      : `View all ${item.commentCount} comment${item.commentCount === 1 ? '' : 's'}`}
                  </button>
                </div>
              </>
            )}
            {item.type === 'event' && (
              <div className="post-card__content">
                <p className="post-card__eyebrow">CAMPUS EVENT</p>
                <h3>{item.title}</h3>
                <p>{item.details || 'No extra details provided.'}</p>
                <p><strong>When:</strong> {new Date(item.startsAt).toLocaleString()}</p>
                <p><strong>Where:</strong> {item.venue}</p>
                <button
                  aria-pressed={item.viewerGoing}
                  disabled={!user?.emailVerified || pendingAction === `event-${item.id}`}
                  onClick={() => void updateRsvp(item)}
                  type="button"
                >{!user?.emailVerified ? 'VERIFY EMAIL TO RSVP' : item.viewerGoing ? 'GOING' : 'I’M GOING'} · {item.goingCount}</button>
              </div>
            )}
            {item.type === 'poll' && (
              <div className="post-card__content">
                <p className="post-card__eyebrow">POLL</p>
                <h3>{item.question}</h3>
                <p className="post-card__poll-status">
                  {item.isOpen ? `Closes ${new Date(item.closesAt).toLocaleString()}` : 'Voting closed'}
                </p>
                <div className="post-card__poll-options">
                  {(() => {
                    const totalVotes = item.options.reduce(
                      (total, option) => total + option.voteCount,
                      0,
                    )
                    return item.options.map((option) => {
                      const percentage = totalVotes
                        ? Math.round((option.voteCount / totalVotes) * 100)
                        : 0
                      return (
                        <button
                          aria-pressed={item.viewerVoteOptionId === option.id}
                          disabled={!user?.emailVerified || pendingAction === `poll-${item.id}` || !item.isOpen}
                          key={option.id}
                          onClick={() => void castVote(item, option.id)}
                          type="button"
                        >
                          <span
                            className="post-card__poll-bar"
                            style={{ width: `${percentage}%` }}
                            aria-hidden="true"
                          />
                          <span className="post-card__poll-label">{option.label}</span>
                          <strong>{percentage}% · {option.voteCount}</strong>
                        </button>
                      )
                    })
                  })()}
                </div>
                {!user?.emailVerified && (
                  <p className="post-card__poll-status">Verify your email to vote.</p>
                )}
                <p className="post-card__poll-total">
                  {item.options.reduce((total, option) => total + option.voteCount, 0)} votes
                </p>
              </div>
            )}
          </article>
        ))}
      </div>
      {reportedPostId !== null && (
        <ReportDialog
          targetType="post"
          targetId={reportedPostId}
          onClose={() => setReportedPostId(null)}
        />
      )}
      {reportedComment !== null && (
        <ReportDialog
          targetType="comment"
          targetId={reportedComment.id}
          onClose={() => setReportedComment(null)}
        />
      )}
      {activeCommentItem && (
        <BottomSheet
          className="comments-sheet"
          eyebrow="CONVERSATION"
          onClose={() => setCommentOpenPostId(null)}
          title="Comments"
        >
          <div className="comments-sheet__body" id={`post-comments-${activeCommentItem.id}`}>
            <p className="comments-sheet__post-author">
              On {displayName(activeCommentItem.identity)}&apos;s post
            </p>
            <div className="comments-sheet__list" ref={commentsListRef}>
              {commentsLoadingPostId === activeCommentItem.id && (
                <p className="comments-sheet__state" role="status">Loading comments…</p>
              )}
              {commentsByPost[activeCommentItem.id]?.length === 0 && (
                <p className="comments-sheet__state">No comments yet. Start the conversation.</p>
              )}
              {commentsByPost[activeCommentItem.id]?.map((comment) => (
                <article className="comments-sheet__comment" key={comment.id}>
                  <Avatar identity={comment.identity} className="comments-sheet__avatar" />
                  <div className="comments-sheet__comment-main">
                    <p className="comments-sheet__comment-text">
                      <strong>{displayName(comment.identity)}</strong>{' '}
                      {comment.body}
                    </p>
                    <div className="comments-sheet__comment-meta">
                      {usernameLabel(comment.identity) && (
                        <small className="post-card__username">
                          {usernameLabel(comment.identity)}
                        </small>
                      )}
                      <time>{formatPostDate(comment.createdAt)}</time>
                      {comment.canDelete ? (
                        <button
                          disabled={!user?.emailVerified ||
                            pendingAction === `delete-comment-${comment.id}`}
                          onClick={() => void deleteComment(activeCommentItem, comment)}
                          type="button"
                        >Delete</button>
                      ) : (
                        <button
                          onClick={() => setReportedComment({
                            id: comment.id,
                            postId: activeCommentItem.id,
                          })}
                          type="button"
                        >Report</button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
            {user?.emailVerified ? (
              <form
                className="comments-sheet__form"
                onSubmit={(event) => void createComment(event, activeCommentItem)}
              >
                <Avatar identity={user?.activeIdentity} className="comments-sheet__avatar" />
                <label className="comments-sheet__input">
                  <span className="sr-only">Add a comment</span>
                  <textarea
                    autoComplete="off"
                    enterKeyHint="send"
                    maxLength="1000"
                    name="body"
                    onInput={(event) => {
                      const field = event.currentTarget
                      field.style.height = 'auto'
                      field.style.height = `${Math.min(field.scrollHeight, 120)}px`
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.shiftKey ||
                          event.nativeEvent.isComposing) return
                      event.preventDefault()
                      event.currentTarget.form?.requestSubmit()
                    }}
                    placeholder="Add a comment…"
                    required
                    rows="1"
                  />
                </label>
                <button
                  disabled={pendingAction === `comment-${activeCommentItem.id}`}
                  type="submit"
                >
                  {pendingAction === `comment-${activeCommentItem.id}` ? 'POSTING…' : 'Post'}
                </button>
              </form>
            ) : (
              <p className="comments-sheet__state">Verify your email to comment.</p>
            )}
          </div>
        </BottomSheet>
      )}
      {isFindPhotosOpen && (
        <BottomSheet
          className="find-photos-sheet"
          eyebrow="PHOTO MATCH"
          onClose={() => setIsFindPhotosOpen(false)}
          title="Find My Photos"
        >
          <form className="find-photos" onSubmit={(event) => void scanForPhotos(event)}>
            {!faceMatchOptIn ? (
              <div className="find-photos__consent-explainer">
                <div className="find-photos__hero">
                  <span aria-hidden="true" className="find-photos__hero-icon">
                    <svg fill="none" height="24" viewBox="0 0 24 24" width="24">
                      <path
                        d="M4 8.5h3l1.5-2h7l1.5 2h3A1.5 1.5 0 0 1 21.5 10v9A1.5 1.5 0 0 1 20 20.5H4A1.5 1.5 0 0 1 2.5 19v-9A1.5 1.5 0 0 1 4 8.5Z"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                      />
                      <circle cx="12" cy="14" r="4" stroke="currentColor" strokeWidth="2" />
                      <path
                        d="M19 2.5l.8 2.2 2.2.8-2.2.8L19 8.5l-.8-2.2-2.2-.8 2.2-.8L19 2.5Z"
                        fill="currentColor"
                      />
                    </svg>
                  </span>
                  <span className="find-photos__hero-title">
                    your photos are out there.
                    <br />
                    let&apos;s find them.
                  </span>
                </div>
                <p>
                  Find My Photos is off. Turning it on lets you search a
                  photographer&apos;s public gallery with a selfie.
                </p>
                <p>
                  <strong>What is sent:</strong> your selfie and the gallery
                  photos in the search are sent to Google&apos;s Gemini service,
                  which compares them to find the same person. Images are
                  re-encoded and downscaled first, which removes EXIF/GPS data.
                </p>
                <p>
                  <strong>Retention:</strong> we store your selfie as your
                  reference photo until you turn this off or delete your face
                  data here or in Settings. One-time scan results are shown
                  only to you and are not stored on our server. Google
                  processes the images under its own terms and retention
                  policies.
                </p>
                <p>
                  <strong>Deleting:</strong> tap &ldquo;Delete my face data&rdquo;
                  in Settings &gt; Privacy, or turn this switch off there, to
                  delete your stored reference photo and any results.
                </p>
                <button
                  className="find-photos__scan"
                  disabled={isEnablingFaceMatch}
                  onClick={() => setIsFaceConsentOpen(true)}
                  type="button"
                >
                  {isEnablingFaceMatch ? 'TURNING ON…' : 'TURN ON FIND MY PHOTOS'}
                </button>
              </div>
            ) : (
              <div className="find-photos__panel">
                {faceMatchNotice && (
                  <p className="find-photos__notice" role="status">{faceMatchNotice}</p>
                )}
            <p className="find-photos__intro">
              Choose a photographer, add a selfie showing exactly one face, and
              we&apos;ll look for you in their public gallery. Your selfie is
              stored as your reference photo and can change at most once every
              30 days. Matching uses Google&apos;s Gemini service. Results are
              shown only to you.
            </p>
            {matchCreators.length === 0 ? (
              <p className="find-photos__empty">
                No photographer galleries are available in this feed yet. Try again
                after Creators share photos.
              </p>
            ) : (
              <>
                <label className="find-photos__field">
                  <span>Photographer</span>
                  <select
                    onChange={(event) => setMatchCreatorId(event.currentTarget.value)}
                    value={matchCreatorId}
                  >
                    {matchCreators.map((creator) => (
                      <option key={creator.id} value={creator.id}>
                        {creator.businessName || creator.username}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="find-photos__field">
                  <span>Selfie</span>
                  <input
                    accept="image/jpeg,image/png,image/webp"
                    capture="user"
                    onChange={(event) => void handleSelfieChange(event)}
                    type="file"
                  />
                </label>
                {matchSelfie && (
                  <img
                    className="find-photos__preview"
                    src={matchSelfie}
                    alt="Selected selfie preview"
                  />
                )}
                <label className="find-photos__consent">
                  <input
                    checked={matchConsent}
                    onChange={(event) => setMatchConsent(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  <span>
                    I agree to send this selfie and the gallery photos to
                    Google&apos;s Gemini service to search this photographer&apos;s
                    public gallery, and to store this selfie as my reference
                    photo.
                  </span>
                </label>
                <button
                  className="find-photos__scan"
                  disabled={isMatching}
                  type="submit"
                >
                  {isMatching ? 'SCANNING…' : 'SCAN'}
                </button>
                <button
                  className="find-photos__delete"
                  disabled={isDeletingFaceData}
                  onClick={() => void deleteFaceData()}
                  type="button"
                >
                  {isDeletingFaceData ? 'DELETING…' : 'Delete my face data'}
                </button>
              </>
            )}
              </div>
            )}
            {matchError && (
              <p className="find-photos__error" role="alert">{matchError}</p>
            )}
            {matchResults && (
              matchResults.length > 0 ? (
                <div className="find-photos__results">
                  <p role="status">
                    Found {matchResults.length} match
                    {matchResults.length === 1 ? '' : 'es'} in {matchScannedCount}
                    {' '}photo{matchScannedCount === 1 ? '' : 's'}.
                  </p>
                  <ul>
                    {matchResults.map((result) => (
                      <li key={result.fileName}>
                        <img
                          alt="Matched gallery photo"
                          loading="lazy"
                          src={result.imageUrl}
                        />
                        <div className="find-photos__result-actions">
                          <button
                            onClick={() => markPhotoNotMe(result.fileName)}
                            type="button"
                          >Not me</button>
                          <button
                            onClick={() => setReportedPhotoFileName(result.fileName)}
                            type="button"
                          >Report this photo</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="find-photos__empty" role="status">
                  No photos matched this selfie in that gallery.
                </p>
              )
            )}
          </form>
        </BottomSheet>
      )}
      {isFaceConsentOpen && (
        <FaceMatchConsentDialog
          busy={isEnablingFaceMatch}
          closing={isFaceConsentClosing}
          onAgree={async () => {
            if (await enableFaceMatch()) closeFaceConsent()
          }}
          onClose={closeFaceConsent}
        />
      )}
      {reportedPhotoFileName && (
        <ReportDialog
          targetType="photo"
          targetId={reportedPhotoFileName}
          onClose={() => setReportedPhotoFileName(null)}
        />
      )}
    </section>
  )
}
