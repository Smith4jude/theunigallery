import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { compressPostPhoto } from '../photographerImageCompression.js'
import Avatar from './Avatar.jsx'
import FaceMatchConsentDialog from './FaceMatchConsentDialog.jsx'
import BottomSheet from './BottomSheet.jsx'
import ModalDialog from './ModalDialog.jsx'
import ReportDialog from './ReportDialog.jsx'
import { PAYMENTS_ENABLED } from '../config.js'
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

// Short, Instagram-style age for comment threads: now / 5m / 2h / 3d / 2w.
function formatCommentAge(value) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  const weeks = Math.floor(days / 7)
  if (weeks < 5) return `${weeks}w`
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
    .format(date)
}

export default function PostFeedPanel({
  user,
  onCreatePost,
  onSessionRefresh,
  refreshTrigger = 0,
}) {
  const navigate = useNavigate()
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
  const [commentSort, setCommentSort] = useState('newest')
  const [expandedReplyIds, setExpandedReplyIds] = useState([])
  const [replyTarget, setReplyTarget] = useState(null)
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
  const [matchBookings, setMatchBookings] = useState([])
  const [pymkPeople, setPymkPeople] = useState([])
  const [pymkRequested, setPymkRequested] = useState([])
  const [pymkBusyId, setPymkBusyId] = useState(null)
  const [pymkConfirmPerson, setPymkConfirmPerson] = useState(null)
  const [pymkConfirmError, setPymkConfirmError] = useState('')
  const [pymkPromptAnswered, setPymkPromptAnswered] = useState(
    user?.pymkPromptAnswered === true,
  )
  const [pymkHidden, setPymkHidden] = useState(user?.hidePeopleYouMayKnow !== false)
  const [pymkPromptBusy, setPymkPromptBusy] = useState(false)
  const [pymkPromptError, setPymkPromptError] = useState('')
  const [pymkRerolled, setPymkRerolled] = useState(false)
  const [pymkRerollBusy, setPymkRerollBusy] = useState(false)
  const [pymkRerollError, setPymkRerollError] = useState('')
  const [savedCreatorIds, setSavedCreatorIds] = useState([])
  const [saveBusyId, setSaveBusyId] = useState(null)
  const [fellowCreators, setFellowCreators] = useState([])
  const [matchSelfie, setMatchSelfie] = useState('')
  const [matchConsent, setMatchConsent] = useState(false)
  const [isMatching, setIsMatching] = useState(false)
  const [matchError, setMatchError] = useState('')
  const [matchResults, setMatchResults] = useState(null)
  const [matchScannedCount, setMatchScannedCount] = useState(0)
  const [isFaceConsentClosing, setIsFaceConsentClosing] = useState(false)
  const [faceMatchNotice, setFaceMatchNotice] = useState('')
  const [featureFlags, setFeatureFlags] = useState({
    faceMatchEnabled: false,
    paywallUnlocksEnabled: false,
    driveEnabled: false,
    fellowCreatorsEnabled: false,
  })
  const discoverFilterRefs = useRef([])
  const feedListRef = useRef(null)
  const commentsListRef = useRef(null)
  const commentInputRef = useRef(null)
  const photoTapRef = useRef(null)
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
  const openComments = commentOpenPostId ? commentsByPost[commentOpenPostId] : null
  const commentThreads = useMemo(() => {
    const list = openComments || []
    const roots = []
    const repliesByParent = new Map()
    for (const comment of list) {
      if (comment.parentId === null || comment.parentId === undefined) {
        roots.push(comment)
      } else {
        const group = repliesByParent.get(comment.parentId) || []
        group.push(comment)
        repliesByParent.set(comment.parentId, group)
      }
    }
    const pinned = roots.find((comment) => comment.pinned) || null
    const ordered = roots.filter((comment) => comment !== pinned)
    ordered.sort((a, b) => {
      if (commentSort === 'top' && b.likeCount !== a.likeCount) {
        return b.likeCount - a.likeCount
      }
      return a.createdAt < b.createdAt ? 1 : -1
    })
    return { pinned, ordered, repliesByParent }
  }, [openComments, commentSort])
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
  const selectedMatchCreator = matchCreators.find(
    (creator) => String(creator.id) === String(matchCreatorId),
  ) || null
  const selectedMatchBooking = matchBookings.find(
    (booking) => String(booking.creatorId) === String(matchCreatorId),
  ) || null

  // Bring a just-posted comment (or reply) into view without jumping the
  // whole sheet: adjust the thread's own scroll position only.
  function scrollCommentIntoView(commentId) {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const list = commentsListRef.current
      const target = list?.querySelector(`[data-comment-id="${commentId}"]`)
      if (!list || !target) return
      const listRect = list.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      if (rect.bottom > listRect.bottom) {
        list.scrollTop += rect.bottom - listRect.bottom + 8
      } else if (rect.top < listRect.top) {
        list.scrollTop -= listRect.top - rect.top + 8
      }
    }))
  }

  function resetCommentsScroll() {
    window.requestAnimationFrame(() => {
      const list = commentsListRef.current
      if (list) list.scrollTop = 0
    })
  }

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
    requestJson('/api/public-config')
      .then((config) => {
        if (!active || !config) return
        setFeatureFlags({
          faceMatchEnabled: config.faceMatchEnabled === true,
          paywallUnlocksEnabled: config.paywallUnlocksEnabled === true,
          driveEnabled: config.driveEnabled === true,
          fellowCreatorsEnabled: config.fellowCreatorsEnabled === true,
        })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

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
        // Use a brand-aligned error message instead of raw Fetch errors
        setError(requestError instanceof Error
          ? 'Trouble loading posts — try refreshing.'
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

  async function deletePost(item) {
    setActionError('')
    setPendingAction(`delete-post-${item.id}`)
    try {
      const result = await requestJson(`/api/posts`, {
        method: 'DELETE',
        body: JSON.stringify({ postId: item.id }),
      })
      if (result.ok) {
        setItems(current => current.filter(entry => entry.id !== item.id))
      }
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not delete the post.')
    } finally {
      setPendingAction('')
    }
  }

  async function loadPostComments(postId) {
    const result = await requestJson(`/api/posts/${postId}/comments`)
    if (!Array.isArray(result.comments)) {
      throw new Error('The comments response was invalid.')
    }
    setCommentsByPost((current) => ({ ...current, [postId]: result.comments }))
  }

  async function toggleComments(item) {
    if (commentOpenPostId === item.id) {
      setCommentOpenPostId(null)
      setReplyTarget(null)
      return
    }
    setCommentOpenPostId(item.id)
    setReplyTarget(null)

    // Refetch every time the sheet opens so comments written by other people
    // appear without a page reload. The cached thread stays on screen while
    // the fresh copy loads.
    setActionError('')
    setCommentsLoadingPostId(item.id)
    try {
      await loadPostComments(item.id)
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not load comments.')
    } finally {
      setCommentsLoadingPostId(null)
    }
  }

  function toggleReplies(commentId) {
    setExpandedReplyIds((current) => current.includes(commentId)
      ? current.filter((id) => id !== commentId)
      : [...current, commentId])
  }

  function startReply(item, comment) {
    setReplyTarget({
      postId: item.id,
      commentId: comment.id,
      username: comment.identity?.username || '',
    })
    window.requestAnimationFrame(() => {
      const field = commentInputRef.current
      if (!field) return
      const mention = comment.identity?.username
        ? `@${comment.identity.username} `
        : ''
      if (!field.value.trim()) field.value = mention
      field.focus()
      field.setSelectionRange(field.value.length, field.value.length)
      field.style.height = 'auto'
      field.style.height = `${Math.min(field.scrollHeight, 120)}px`
    })
  }

  function cancelReply() {
    const mention = replyTarget?.username ? `@${replyTarget.username} ` : ''
    const field = commentInputRef.current
    if (field && mention && field.value.startsWith(mention)) {
      field.value = field.value.slice(mention.length)
      field.style.height = ''
    }
    setReplyTarget(null)
  }

  async function toggleCommentLike(item, comment) {
    const action = `comment-like-${comment.id}`
    if (pendingAction === action) return
    const liked = !comment.viewerLiked
    setActionError('')
    setPendingAction(action)
    try {
      const result = await requestJson(
        `/api/posts/${item.id}/comments/${comment.id}/like`,
        { method: liked ? 'POST' : 'DELETE' },
      )
      setCommentsByPost((current) => ({
        ...current,
        [item.id]: (current[item.id] || []).map((entry) =>
          entry.id === comment.id
            ? {
                ...entry,
                viewerLiked: result.liked === true,
                likeCount: Number(result.likeCount) || 0,
              }
            : entry),
      }))
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not update the comment like.')
    } finally {
      setPendingAction('')
    }
  }

  async function toggleCommentPin(item, comment) {
    const action = `pin-comment-${comment.id}`
    if (pendingAction === action) return
    const pinned = !comment.pinned
    setActionError('')
    setPendingAction(action)
    try {
      const result = await requestJson(
        `/api/posts/${item.id}/comments/${comment.id}/pin`,
        { method: pinned ? 'POST' : 'DELETE' },
      )
      setCommentsByPost((current) => ({
        ...current,
        [item.id]: (current[item.id] || []).map((entry) => {
          if (entry.id === comment.id) {
            return { ...entry, pinned: result.pinned === true }
          }
          return result.pinned === true ? { ...entry, pinned: false } : entry
        }),
      }))
      resetCommentsScroll()
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not pin the comment.')
    } finally {
      setPendingAction('')
    }
  }

  async function createComment(event, item) {
    event.preventDefault()
    const form = event.currentTarget
    const formData = new FormData(form)
    const body = String(formData.get('body') || '').trim()
    if (!body) return
    const reply = replyTarget?.postId === item.id ? replyTarget : null

    setActionError('')
    setPendingAction(`comment-${item.id}`)
    try {
      const result = await requestJson(`/api/posts/${item.id}/comments`, {
        method: 'POST',
        body: JSON.stringify(reply ? { body, parentId: reply.commentId } : { body }),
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
      if (reply) {
        setExpandedReplyIds((current) => current.includes(reply.commentId)
          ? current
          : [...current, reply.commentId])
        setReplyTarget(null)
      }
      scrollCommentIntoView(result.comment.id)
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
    const removedCount = 1 + (commentsByPost[item.id] || [])
      .filter((entry) => entry.parentId === comment.id).length
    try {
      await requestJson(`/api/posts/${item.id}/comments/${comment.id}`, {
        method: 'DELETE',
      })
      setCommentsByPost((current) => ({
        ...current,
        [item.id]: (current[item.id] || []).filter((entry) =>
          entry.id !== comment.id && entry.parentId !== comment.id),
      }))
      setItems((current) => current.map((entry) =>
        entry.type === 'photo' && entry.id === item.id
          ? { ...entry, commentCount: Math.max(0, entry.commentCount - removedCount) }
          : entry))
      if (replyTarget?.commentId === comment.id) setReplyTarget(null)
    } catch (requestError) {
      setActionError(requestError instanceof Error
        ? requestError.message
        : 'Could not delete the comment.')
    } finally {
      setPendingAction('')
    }
  }

  function renderComment(comment, isReply = false) {
    const replies = commentThreads.repliesByParent.get(comment.id) || []
    const repliesOpen = expandedReplyIds.includes(comment.id)
    const likeAction = `comment-like-${comment.id}`
    return (
      <article
        className={`comments-sheet__comment${isReply ? ' comments-sheet__comment--reply' : ''}`}
        data-comment-id={comment.id}
        key={comment.id}
      >
        <Avatar identity={comment.identity} className="comments-sheet__avatar" />
        <div className="comments-sheet__comment-main">
          {comment.pinned && (
            <p className="comments-sheet__pinned">Pinned</p>
          )}
          <p className="comments-sheet__comment-text">
            <strong>{displayName(comment.identity)}</strong>{' '}
            {comment.body}
          </p>
          <div className="comments-sheet__comment-meta">
            <time dateTime={comment.createdAt}>
              {formatCommentAge(comment.createdAt)}
            </time>
            {user?.emailVerified && !isReply && (
              <button
                onClick={() => startReply(activeCommentItem, comment)}
                type="button"
              >
                Reply
              </button>
            )}
            {comment.canDelete ? (
              <button
                disabled={!user?.emailVerified ||
                  pendingAction === `delete-comment-${comment.id}`}
                onClick={() => void deleteComment(activeCommentItem, comment)}
                type="button"
              >
                Delete
              </button>
            ) : (
              <button
                onClick={() => setReportedComment({
                  id: comment.id,
                  postId: activeCommentItem.id,
                })}
                type="button"
              >
                Report
              </button>
            )}
            {comment.canPin && (
              <button
                disabled={!user?.emailVerified ||
                  pendingAction === `pin-comment-${comment.id}`}
                onClick={() => void toggleCommentPin(activeCommentItem, comment)}
                type="button"
              >
                {comment.pinned ? 'Unpin' : 'Pin'}
              </button>
            )}
          </div>
          {!isReply && replies.length > 0 && (
            <button
              aria-expanded={repliesOpen}
              className="comments-sheet__replies-toggle"
              onClick={() => toggleReplies(comment.id)}
              type="button"
            >
              {repliesOpen
                ? 'Hide replies'
                : `View ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`}
            </button>
          )}
          {!isReply && repliesOpen && (
            <div className="comments-sheet__replies">
              {replies.map((reply) => renderComment(reply, true))}
            </div>
          )}
        </div>
        <button
          aria-label={`${comment.viewerLiked ? 'Unlike' : 'Like'} comment by ${displayName(comment.identity)}; ${comment.likeCount} ${comment.likeCount === 1 ? 'like' : 'likes'}`}
          aria-pressed={comment.viewerLiked}
          className={`comments-sheet__like${comment.viewerLiked ? ' is-liked' : ''}`}
          disabled={!user?.emailVerified || pendingAction === likeAction}
          onClick={() => void toggleCommentLike(activeCommentItem, comment)}
          type="button"
        >
          <svg aria-hidden="true" fill="none" height="18" viewBox="0 0 24 24" width="18">
            <path
              d="M12 20.4S4.6 15.9 4.6 10.6A4.3 4.3 0 0 1 12 7.7a4.3 4.3 0 0 1 7.4 2.9c0 5.3-7.4 9.8-7.4 9.8Z"
              fill={comment.viewerLiked ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.9"
            />
          </svg>
          {comment.likeCount > 0 && (
            <span className="comments-sheet__like-count">{comment.likeCount}</span>
          )}
        </button>
      </article>
    )
  }

  // Double-tap on a photo card likes/unlikes the post (same as the heart).
  function handlePhotoTap(item) {
    const now = Date.now()
    const last = photoTapRef.current
    if (!last || last.id !== item.id || now - last.last > 320) {
      photoTapRef.current = { id: item.id, last: now }
      return
    }
    photoTapRef.current = null
    void toggleLike(item)
  }

  function suggestedReason(person) {
    const count = Number(person.mutualFriends) || 0
    return `${count} mutual ${count === 1 ? 'friend' : 'friends'}`
  }

  async function answerPymkPrompt(choice) {
    if (pymkPromptBusy) return
    setPymkPromptError('')
    setPymkPromptBusy(true)
    try {
      const data = await requestJson('/api/settings/people-you-may-know', {
        method: 'POST',
        body: JSON.stringify({ promptChoice: choice }),
      })
      const turnedOn = choice === 'turn_on'
      setPymkPromptAnswered(true)
      setPymkHidden(typeof data?.hidePeopleYouMayKnow === 'boolean'
        ? data.hidePeopleYouMayKnow
        : !turnedOn)
      if (turnedOn) {
        setPymkRerolled(false)
        setPymkRerollError('')
      }
      if (typeof onSessionRefresh === 'function') {
        try {
          await onSessionRefresh()
        } catch {
          // The choice is already saved and reflected locally.
        }
      }
    } catch (promptError) {
      setPymkPromptError(getErrorMessage(promptError, 'Could not save your choice.'))
    } finally {
      setPymkPromptBusy(false)
    }
  }

  async function rerollSuggestedPeople() {
    if (pymkRerollBusy || pymkRerolled) return
    setPymkRerollError('')
    setPymkRerollBusy(true)
    try {
      const data = await requestJson('/api/suggestions/people/reroll', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      const fresh = Array.isArray(data.people) ? data.people : []
      setPymkPeople(fresh)
      setPymkRequested((current) =>
        current.filter((id) => fresh.some((person) => person.id === id)))
      setPymkRerolled(true)
    } catch (rerollError) {
      if (rerollError?.status === 429) setPymkRerolled(true)
      setPymkRerollError(getErrorMessage(rerollError, 'Could not re-roll suggestions.'))
    } finally {
      setPymkRerollBusy(false)
    }
  }

  async function dismissSuggestedPerson(person) {
    setActionError('')
    setPymkBusyId(person.id)
    try {
      await requestJson('/api/suggestions/people/not-interested', {
        method: 'POST',
        body: JSON.stringify({ userId: person.id }),
      })
      setPymkPeople((current) =>
        current.filter((candidate) => candidate.id !== person.id))
      setPymkRequested((current) =>
        current.filter((id) => id !== person.id))
    } catch (dismissError) {
      setActionError(getErrorMessage(dismissError, 'Could not hide that suggestion.'))
    } finally {
      setPymkBusyId(null)
    }
  }

  async function addSuggestedPerson(person) {
    setActionError('')
    setPymkBusyId(person.id)
    try {
      await requestJson('/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ username: person.username }),
      })
      setPymkRequested((current) =>
        current.includes(person.id) ? current : [...current, person.id])
    } catch (addError) {
      setActionError(getErrorMessage(addError, 'Could not send the friend request.'))
    } finally {
      setPymkBusyId(null)
    }
  }

  async function removeSuggestedPerson(person) {
    setPymkConfirmError('')
    setPymkBusyId(person.id)
    try {
      await requestJson(`/api/friends/requests/${person.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setPymkRequested((current) => current.filter((id) => id !== person.id))
      setPymkConfirmPerson(null)
    } catch (removeError) {
      setPymkConfirmError(getErrorMessage(removeError, 'Could not remove the friend request.'))
    } finally {
      setPymkBusyId(null)
    }
  }

  async function toggleSaveCreator(identity) {
    const creatorIdentityId = identity?.id
    if (!Number.isSafeInteger(creatorIdentityId)) return
    const currentlySaved = savedCreatorIds.includes(creatorIdentityId)
    const removedFellow = currentlySaved
      ? null
      : fellowCreators.find((creator) => creator.creatorIdentityId === creatorIdentityId) || null
    setActionError('')
    setSaveBusyId(creatorIdentityId)
    setSavedCreatorIds((current) => (currentlySaved
      ? current.filter((id) => id !== creatorIdentityId)
      : [...current, creatorIdentityId]))
    if (!currentlySaved) {
      setFellowCreators((current) =>
        current.filter((creator) => creator.creatorIdentityId !== creatorIdentityId))
    }
    try {
      await requestJson(currentlySaved ? '/api/saved-creators/remove' : '/api/saved-creators', {
        method: 'POST',
        body: JSON.stringify({ creatorIdentityId }),
      })
    } catch (saveError) {
      setSavedCreatorIds((current) => (currentlySaved
        ? [...current, creatorIdentityId]
        : current.filter((id) => id !== creatorIdentityId)))
      if (removedFellow) {
        setFellowCreators((current) => (current.some(
          (creator) => creator.creatorIdentityId === creatorIdentityId,
        ) ? current : [...current, removedFellow]))
      }
      setActionError(getErrorMessage(saveError, 'Could not update saved photographers.'))
    } finally {
      setSaveBusyId(null)
    }
  }

  function savePhotographerButton(identity) {
    if (!featureFlags.driveEnabled) return null
    if (!identity?.businessName || identity.id === user?.activeIdentity?.id) return null
    const saved = savedCreatorIds.includes(identity.id)
    return (
      <button
        aria-label={saved
          ? `Unsave photographer ${displayName(identity)}`
          : `Save photographer ${displayName(identity)}`}
        aria-pressed={saved}
        className={`post-card__action post-card__action--save${saved ? ' is-saved' : ''}`}
        disabled={!user?.emailVerified || saveBusyId === identity.id}
        onClick={() => void toggleSaveCreator(identity)}
        type="button"
      >
        <svg
          aria-hidden="true"
          fill={saved ? 'currentColor' : 'none'}
          height="22"
          viewBox="0 0 24 24"
          width="22"
        >
          <path
            d="M6 3.5h12A1.5 1.5 0 0 1 19.5 5v16L12 16.7 4.5 21V5A1.5 1.5 0 0 1 6 3.5Z"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.9"
          />
        </svg>
        <span>{saved ? 'Saved' : 'Save'}</span>
      </button>
    )
  }

  async function connectBookingPairing(booking) {
    setMatchError('')
    try {
      const data = await requestJson('/api/pair/claim', {
        method: 'POST',
        body: JSON.stringify({ bookingId: booking.id }),
      })
      setIsFindPhotosOpen(false)
      navigate(`/connected/${data.pairingId}`)
    } catch (connectError) {
      setMatchError(getErrorMessage(connectError, 'Could not connect with this creator.'))
    }
  }

  function viewCreatorPhotos() {
    setIsFindPhotosOpen(false)
    setActiveTab('for-you')
    setRoleFilter('creator')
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
    if (user?.activeIdentity?.type === 'personal') {
      requestJson('/bookings?includePairing=1')
        .then((data) => {
          const list = Array.isArray(data.bookings) ? data.bookings : []
          setMatchBookings(list)
          const latest = list.find((booking) =>
            booking.creatorId &&
            matchCreators.some((creator) =>
              String(creator.id) === String(booking.creatorId)))
          if (latest) setMatchCreatorId(String(latest.creatorId))
        })
        .catch(() => setMatchBookings([]))
    }
  }

  useEffect(() => {
    if (user?.pymkPromptAnswered === true) setPymkPromptAnswered(true)
    if (typeof user?.hidePeopleYouMayKnow === 'boolean') {
      setPymkHidden(user.hidePeopleYouMayKnow)
    }
  }, [user?.id, user?.pymkPromptAnswered, user?.hidePeopleYouMayKnow])

  useEffect(() => {
    if (user?.emailVerified !== true || pymkHidden) {
      setPymkPeople([])
      return undefined
    }
    let active = true
    requestJson('/api/suggestions/people')
      .then((data) => {
        if (active) setPymkPeople(Array.isArray(data.people) ? data.people : [])
      })
      .catch(() => { if (active) setPymkPeople([]) })
    return () => { active = false }
  }, [user?.emailVerified, user?.id, pymkHidden])

  useEffect(() => {
    if (user?.emailVerified !== true) return undefined
    let active = true
    requestJson('/api/suggestions/fellow-creators')
      .then((data) => {
        if (active) setFellowCreators(Array.isArray(data.creators) ? data.creators : [])
      })
      .catch(() => { if (active) setFellowCreators([]) })
    return () => { active = false }
  }, [user?.emailVerified])

  useEffect(() => {
    const savedIds = items
      .filter((item) => item.savedByViewer && item.identity?.id)
      .map((item) => item.identity.id)
    if (savedIds.length === 0) return undefined
    const frame = window.requestAnimationFrame(() => {
      setSavedCreatorIds((current) => [...new Set([...current, ...savedIds])])
    })
    return () => window.cancelAnimationFrame(frame)
  }, [items])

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
        setFaceMatchNotice('Visual Match is on. Add a reference photo to scan.')
      }
      return data.faceMatchOptIn === true
    } catch (requestError) {
      setMatchError(requestError instanceof Error
        ? requestError.message
        : 'Could not turn on Visual Match.')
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
      setMatchError('Add a reference photo first.')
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
      {!featureFlags.faceMatchEnabled && (
        <p className="post-feed__banner" role="status">
          {'Visual Match is paused for maintenance. You can still delete your reference image in Settings.'}
        </p>
      )}
      {PAYMENTS_ENABLED && !featureFlags.paywallUnlocksEnabled && (
        <p className="post-feed__banner" role="status">
          {'Payments are paused. Your existing unlocks are still available.'}
        </p>
      )}
      <div className="post-feed__search-row">
        <label className="post-feed__search">
          <span aria-hidden="true">⌕</span>
          <span className="sr-only">Search posts or an exact username</span>
          <span className="post-feed__search-field">
            <input
              onChange={(event) => setQuery(event.target.value)}
              placeholder={query ? 'Search posts or exact username…' : undefined}
              type="search"
              value={query}
            />
            {!query && (
              <span aria-hidden="true" className="post-feed__search-placeholder">
                <span className="post-feed__search-placeholder-scroll">
                  <span>Search posts or exact username…</span>
                  <span>Search posts or exact username…</span>
                </span>
              </span>
            )}
          </span>
        </label>
        {featureFlags.faceMatchEnabled && (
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
            Find My Photos / Items
          </button>
        )}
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
        {actionError && !activeCommentItem && (
          <p className="post-feed__error" role="alert">{actionError}</p>
        )}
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
        {pymkPeople.length > 0 && activeTab === 'for-you' && roleFilter === 'all' && (
          <section className="pymk" aria-label="People you may know">
            <div className="pymk__header">
              <h3>People you may know</h3>
              <button
                className="pymk__reroll"
                disabled={pymkRerollBusy || pymkRerolled}
                onClick={() => void rerollSuggestedPeople()}
                type="button"
              >
                {pymkRerolled ? 'Re-rolled today' : pymkRerollBusy ? 'Re-rolling…' : 'Re-roll'}
              </button>
            </div>
            {pymkRerollError && (
              <p className="pymk__error" role="alert">{pymkRerollError}</p>
            )}
            <div className="pymk__rail">
              {pymkPeople.map((person) => {
                const requested = pymkRequested.includes(person.id)
                const busy = pymkBusyId === person.id
                return (
                  <article className="pymk__card" key={person.id}>
                    <Avatar
                      className="pymk__avatar"
                      identity={person}
                      name={person.name}
                      role="student"
                    />
                    <strong>{person.name}</strong>
                    <span className="pymk__username">@{person.username}</span>
                    <span className="pymk__reason">{suggestedReason(person)}</span>
                    <div className="pymk__actions">
                      <button
                        aria-label={requested
                          ? `Request sent to ${person.name}. Activate to remove.`
                          : undefined}
                        className={requested ? 'pymk__card-button--sent' : undefined}
                        disabled={busy}
                        onClick={() => {
                          if (requested) {
                            setPymkConfirmError('')
                            setPymkConfirmPerson(person)
                          } else {
                            void addSuggestedPerson(person)
                          }
                        }}
                        type="button"
                      >
                        {requested
                          ? 'Request sent'
                          : busy
                            ? 'Adding…'
                            : 'Add'}
                      </button>
                      <button
                        aria-label={`Not interested in ${person.name}`}
                        className="pymk__dismiss"
                        disabled={busy}
                        onClick={() => void dismissSuggestedPerson(person)}
                        type="button"
                      >
                        Not interested
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        )}
        {featureFlags.fellowCreatorsEnabled && fellowCreators.length > 0 && activeTab === 'for-you' && roleFilter === 'all' && (
          <section className="pymk" aria-label="Fellow creators">
            <div className="pymk__header">
              <h3>Fellow Creators</h3>
            </div>
            <div className="pymk__rail">
              {fellowCreators.map((creator) => {
                const identity = {
                  id: creator.creatorIdentityId,
                  businessName: creator.businessName,
                  username: creator.username,
                  photoUrl: creator.photoUrl || undefined,
                }
                const reasonParts = []
                if (creator.mutualSavers >= 2) {
                  reasonParts.push('2+ friends saved this creator')
                } else if (creator.mutualSavers === 1) {
                  reasonParts.push('A friend saved this creator')
                }
                if (creator.saversCount >= 3) {
                  reasonParts.push('Popular on campus')
                }
                return (
                  <article className="pymk__card" key={creator.creatorIdentityId}>
                    <Avatar
                      className="pymk__avatar"
                      identity={identity}
                      name={creator.businessName}
                      role="creator"
                    />
                    <strong>{creator.businessName}</strong>
                    <span className="pymk__username">@{creator.username}</span>
                    {creator.category && (
                      <span className="pymk__reason">{creator.category}</span>
                    )}
                    <span className="pymk__reason">{reasonParts.join(' · ')}</span>
                    {savePhotographerButton(identity)}
                    <button className="pymk__view" onClick={viewCreatorPhotos} type="button">
                      View
                    </button>
                  </article>
                )
              })}
            </div>
          </section>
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
                  onClick={() => handlePhotoTap(item)}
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
                    {item.identity?.id === user?.activeIdentity?.id && (
                      <button
                        aria-label={`Delete post by ${displayName(item.identity)}`}
                        className="post-card__action post-card__action--danger"
                        onClick={() => void deletePost(item)}
                        type="button"
                      >
                        Delete
                      </button>
                    )}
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
                    {savePhotographerButton(item.identity)}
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
                {savePhotographerButton(item.identity)}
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
                {savePhotographerButton(item.identity)}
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
          onClose={() => {
            setCommentOpenPostId(null)
            setReplyTarget(null)
          }}
          title="Comments"
        >
          <div className="comments-sheet__body" id={`post-comments-${activeCommentItem.id}`}>
            <div className="comments-sheet__caption">
              <Avatar
                identity={activeCommentItem.identity}
                className="comments-sheet__avatar"
              />
              <p className="comments-sheet__caption-text">
                <strong>{displayName(activeCommentItem.identity)}</strong>{' '}
                {activeCommentItem.caption || 'Shared a photo'}
              </p>
            </div>
            <div
              aria-label="Sort comments"
              className="comments-sheet__sort"
              role="group"
            >
              <button
                aria-pressed={commentSort === 'newest'}
                className={commentSort === 'newest' ? 'is-active' : ''}
                onClick={() => {
                  setCommentSort('newest')
                  resetCommentsScroll()
                }}
                type="button"
              >
                Newest
              </button>
              <button
                aria-pressed={commentSort === 'top'}
                className={commentSort === 'top' ? 'is-active' : ''}
                onClick={() => {
                  setCommentSort('top')
                  resetCommentsScroll()
                }}
                type="button"
              >
                Top
              </button>
            </div>
            <div className="comments-sheet__list" ref={commentsListRef}>
              {actionError && (
                <p className="comments-sheet__error" role="alert">{actionError}</p>
              )}
              {commentsLoadingPostId === activeCommentItem.id && (
                <p className="comments-sheet__state" role="status">Loading comments…</p>
              )}
              {commentsByPost[activeCommentItem.id]?.length === 0 && (
                <p className="comments-sheet__state">No comments yet. Start the conversation.</p>
              )}
              {commentThreads.pinned && renderComment(commentThreads.pinned)}
              {commentThreads.ordered.map((comment) => renderComment(comment))}
            </div>
            {replyTarget && replyTarget.postId === activeCommentItem.id && (
              <div className="comments-sheet__reply-chip">
                <span>
                  Replying to <strong>@{replyTarget.username}</strong>
                </span>
                <button
                  aria-label="Cancel reply"
                  onClick={cancelReply}
                  type="button"
                >
                  ×
                </button>
              </div>
            )}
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
                    ref={commentInputRef}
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
      {isFindPhotosOpen && featureFlags.faceMatchEnabled && (
        <BottomSheet
          className="find-photos-sheet"
          eyebrow="PHOTO MATCH"
          onClose={() => setIsFindPhotosOpen(false)}
          title="Visual Search"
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
                  Visual Match is off. Turning it on lets you search a
                  photographer&apos;s public gallery with a reference photo.
                </p>
                <p>
                  <strong>What is sent:</strong> your reference photo and the gallery
                  photos in the search are sent to Google&apos;s Gemini service,
                  which compares them to find the same person, pet, or object. Images are
                  re-encoded and downscaled first, which removes EXIF/GPS data.
                </p>
                <p>
                  <strong>Retention:</strong> we store your reference photo as your
                  reference image until you turn this off or delete your reference
                  image here or in Settings. One-time scan results are shown
                  only to you and are not stored on our server. Google
                  processes the images under its own terms and retention
                  policies.
                </p>
                <p>
                  <strong>Deleting:</strong> tap &ldquo;Delete my reference image&rdquo;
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
              Choose a photographer, add a reference photo showing the person, pet, clothing, or object clearly, and
              we&apos;ll look for it in their public gallery. Your reference photo is
              stored as your reference image and can change at most once every
              30 days. Matching uses Google&apos;s Gemini service. Results are
              shown only to you.
            </p>
            {selectedMatchBooking && (
              <p className="find-photos__notice" role="status">
                From your booking with{' '}
                {selectedMatchCreator?.businessName || 'this creator'} — we picked
                this creator first.
              </p>
            )}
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
                    alt="Selected reference photo preview"
                  />
                )}
                <label className="find-photos__consent">
                  <input
                    checked={matchConsent}
                    onChange={(event) => setMatchConsent(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  <span>
                    I agree to send this reference photo and the gallery photos to
                    Google&apos;s Gemini service to search this photographer&apos;s
                    public gallery, and to store this reference photo as my reference
                    image.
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
                  {isDeletingFaceData ? 'DELETING…' : 'Delete my reference image'}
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
                  {selectedMatchCreator && (
                    <div className="find-photos__creator-first">
                      <p>
                        Your original creator:{' '}
                        <strong>
                          {selectedMatchCreator.businessName || (selectedMatchCreator.username ? `@${selectedMatchCreator.username}` : '')}
                        </strong>
                      </p>
                      <div className="find-photos__result-actions">
                        {savePhotographerButton(selectedMatchCreator)}
                        <button onClick={viewCreatorPhotos} type="button">
                          See their photos
                        </button>
                        {selectedMatchBooking?.pairing?.status === 'waiting' && (
                          <button
                            onClick={() => void connectBookingPairing(selectedMatchBooking)}
                            type="button"
                          >
                            Connect with this creator
                          </button>
                        )}
                        {selectedMatchBooking?.pairing?.status === 'claimed' && (
                          <button
                            onClick={() => {
                              setIsFindPhotosOpen(false)
                              navigate(`/connected/${selectedMatchBooking.pairing.id}`)
                            }}
                            type="button"
                          >
                            View shared photos
                          </button>
                        )}
                      </div>
                    </div>
                  )}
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
                  No photos matched this reference photo in that gallery.
                </p>
              )
            )}
          </form>
        </BottomSheet>
      )}
      {pymkConfirmPerson && (
        <ModalDialog
          busy={pymkBusyId === pymkConfirmPerson.id}
          describedBy="pymk-remove-body"
          labelledBy="pymk-remove-title"
          onClose={() => setPymkConfirmPerson(null)}
        >
          <h2 className="modal-dialog__title" id="pymk-remove-title">
            Remove friend request?
          </h2>
          <div className="modal-dialog__body" id="pymk-remove-body">
            <p>
              {pymkConfirmPerson.name} won't be notified that you cancelled
              this request.
            </p>
            {pymkConfirmError && (
              <p className="find-photos__error" role="alert">{pymkConfirmError}</p>
            )}
          </div>
          <div className="modal-dialog__actions">
            <button
              className="modal-dialog__button"
              disabled={pymkBusyId === pymkConfirmPerson.id}
              onClick={() => setPymkConfirmPerson(null)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="modal-dialog__button modal-dialog__button--danger"
              disabled={pymkBusyId === pymkConfirmPerson.id}
              onClick={() => void removeSuggestedPerson(pymkConfirmPerson)}
              type="button"
            >
              Remove
            </button>
          </div>
        </ModalDialog>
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
      {user?.emailVerified === true && user?.role !== 'admin' &&
        pymkPromptAnswered !== true && (
        <BottomSheet
          eyebrow="PEOPLE YOU MAY KNOW"
          onClose={() => {
            if (!pymkPromptBusy) void answerPymkPrompt('not_now')
          }}
          title="Find people through mutual friends"
        >
          <div className="pymk-prompt">
            <p>
              People you may know uses only mutual accepted friends. Someone is
              suggested only when you share two or more mutual friends.
            </p>
            <p>
              When this is on, your name, profile photo, and mutual-friend count
              are shown on suggestion cards. Nothing else is used or shown — not
              your location, events, bookings, or creator connections.
            </p>
            <p>
              You can change both settings at any time in Settings.
            </p>
            {pymkPromptError && (
              <p className="pymk-prompt__error" role="alert">{pymkPromptError}</p>
            )}
            <div className="pymk-prompt__actions">
              <button
                aria-busy={pymkPromptBusy}
                className="pymk-prompt__button pymk-prompt__button--secondary"
                disabled={pymkPromptBusy}
                onClick={() => void answerPymkPrompt('not_now')}
                type="button"
              >
                Not now
              </button>
              <button
                aria-busy={pymkPromptBusy}
                className="pymk-prompt__button pymk-prompt__button--primary"
                disabled={pymkPromptBusy}
                onClick={() => void answerPymkPrompt('turn_on')}
                type="button"
              >
                Turn on
              </button>
            </div>
          </div>
        </BottomSheet>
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
