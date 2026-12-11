import { useEffect, useMemo, useRef, useState } from 'react'
import { requestJson } from '../lib/api.js'
import Avatar from './Avatar.jsx'
import BottomSheet from './BottomSheet.jsx'
import ReportDialog from './ReportDialog.jsx'
import './PostFeedPanel.css'

const feedTabs = [
  { id: 'for-you', label: 'For you' },
  { id: 'nearby', label: 'Nearby' },
  { id: 'events', label: 'Events' },
  { id: 'polls', label: 'Polls' },
]

const feedRoleFilters = [
  { id: 'all', label: 'All' },
  { id: 'creator', label: 'Creators' },
  { id: 'student', label: 'Students' },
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
  const tabRefs = useRef([])
  const feedListRef = useRef(null)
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

  function handleTabKeyDown(event, currentIndex) {
    let nextIndex = currentIndex
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % feedTabs.length
    else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + feedTabs.length) % feedTabs.length
    } else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = feedTabs.length - 1
    else return

    event.preventDefault()
    const nextTab = feedTabs[nextIndex]
    setActiveTab(nextTab.id)
    tabRefs.current[nextIndex]?.focus()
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
    if (Object.prototype.hasOwnProperty.call(commentsByPost, item.id)) return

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

  return (
    <section className="post-feed" aria-label="Discover">
      <header className="post-feed__header">
        <div>
          <p>THEUNIGALLERY</p>
          <h2>Discover</h2>
        </div>
      </header>
      <button
        aria-describedby="post-feed__find-photos-hint"
        className="post-feed__find-photos"
        disabled
        type="button"
      >
        Find My Photos
        <span id="post-feed__find-photos-hint">Coming soon</span>
      </button>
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
      <div className="post-feed__role-filter" role="group" aria-label="Filter posts by profile type">
        {feedRoleFilters.map((filter) => (
          <button
            aria-pressed={roleFilter === filter.id}
            className={roleFilter === filter.id ? 'is-active' : ''}
            key={filter.id}
            onClick={() => {
              setError('')
              setRoleFilter(filter.id)
            }}
            type="button"
          >
            {filter.label}
          </button>
        ))}
      </div>
      <div className="post-feed__tabs" role="tablist" aria-label="Discover feed">
        {feedTabs.map((tab, index) => (
          <button
            aria-controls="post-feed__panel"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? 'is-active' : ''}
            id={`post-feed__tab-${tab.id}`}
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(event) => handleTabKeyDown(event, index)}
            ref={(element) => { tabRefs.current[index] = element }}
            role="tab"
            tabIndex={activeTab === tab.id ? 0 : -1}
            type="button"
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        aria-labelledby={`post-feed__tab-${activeTab}`}
        className="post-feed__list"
        id="post-feed__panel"
        onTouchEnd={handleFeedTouchEnd}
        onTouchStart={handleFeedTouchStart}
        ref={feedListRef}
        role="tabpanel"
        tabIndex={0}
      >
        {isRefreshing && !isFeedLoading && (
          <p className="post-feed__refresh-status" role="status">Refreshing posts…</p>
        )}
        {isFeedLoading && (
          <>
            <div className="post-feed__skeletons" aria-hidden="true">
              <div className="post-feed__skeleton" />
              <div className="post-feed__skeleton" />
              <div className="post-feed__skeleton" />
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
                {item.caption && <p className="post-card__caption">{item.caption}</p>}
                <div className="post-card__engagement">
                  <button
                    aria-label={`${item.viewerLiked ? 'Unlike' : 'Like'} post by ${displayName(item.identity)}; ${item.likeCount} likes`}
                    aria-pressed={item.viewerLiked}
                    disabled={!user?.emailVerified || pendingAction === `like-${item.id}`}
                    onClick={() => void toggleLike(item)}
                    type="button"
                  >{item.viewerLiked ? 'LIKED' : 'LIKE'} · {item.likeCount}</button>
                  <button
                    aria-expanded={commentOpenPostId === item.id}
                    onClick={() => void toggleComments(item)}
                    type="button"
                  >{commentOpenPostId === item.id ? 'HIDE COMMENTS' : 'COMMENTS'} · {item.commentCount}</button>
                </div>
                {item.identity?.id !== user?.activeIdentity?.id && (
                  <button
                    className="post-card__report"
                    onClick={() => setReportedPostId(item.id)}
                    type="button"
                  >REPORT POST</button>
                )}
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
            {commentsLoadingPostId === activeCommentItem.id && (
              <p role="status">Loading comments…</p>
            )}
            {commentsByPost[activeCommentItem.id]?.length === 0 && (
              <p>No comments yet. Start the conversation.</p>
            )}
            {commentsByPost[activeCommentItem.id]?.map((comment) => (
              <article className="comments-sheet__comment" key={comment.id}>
                <div>
                  <strong>{displayName(comment.identity)}</strong>
                  {usernameLabel(comment.identity) && (
                    <small className="post-card__username">
                      {usernameLabel(comment.identity)}
                    </small>
                  )}
                  <time>{formatPostDate(comment.createdAt)}</time>
                </div>
                <p>{comment.body}</p>
                {comment.canDelete ? (
                  <button
                    disabled={!user?.emailVerified ||
                      pendingAction === `delete-comment-${comment.id}`}
                    onClick={() => void deleteComment(activeCommentItem, comment)}
                    type="button"
                  >DELETE</button>
                ) : (
                  <button
                    onClick={() => setReportedComment({
                      id: comment.id,
                      postId: activeCommentItem.id,
                    })}
                    type="button"
                  >REPORT COMMENT</button>
                )}
              </article>
            ))}
            {user?.emailVerified ? (
              <form
                className="comments-sheet__form"
                onSubmit={(event) => void createComment(event, activeCommentItem)}
              >
                <label>
                  Add a comment
                  <textarea maxLength="1000" name="body" required rows="2" />
                </label>
                <button
                  disabled={pendingAction === `comment-${activeCommentItem.id}`}
                  type="submit"
                >
                  {pendingAction === `comment-${activeCommentItem.id}` ? 'POSTING…' : 'COMMENT'}
                </button>
              </form>
            ) : (
              <p>Verify your email to comment.</p>
            )}
          </div>
        </BottomSheet>
      )}
    </section>
  )
}
