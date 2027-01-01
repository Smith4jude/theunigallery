import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { io } from 'socket.io-client'
import { useAuth } from '../context/useAuth.js'
import ChatPanel from '../components/ChatPanel.jsx'
import CreatePostSheet from '../components/CreatePostSheet.jsx'
import CreatorAvailabilityControls from '../components/CreatorAvailabilityControls.jsx'
import EmailVerificationNotice from '../components/EmailVerificationNotice.jsx'
import MapPeek from '../components/MapPeek.jsx'
import ModalDialog from '../components/ModalDialog.jsx'
import PostFeedPanel from '../components/PostFeedPanel.jsx'
import ProfilePanel from '../components/ProfilePanel.jsx'
import ReportSheet from '../components/ReportSheet.jsx'
import Avatar from '../components/Avatar.jsx'
import BookingRequestSheet from '../components/BookingRequestSheet.jsx'
import BottomSheet from '../components/BottomSheet.jsx'
import SharingControl from '../components/SharingControl.jsx'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { filterNearbyUsers } from '../lib/nearbyFilter.js'
import { getFriendsFilterEmptyState } from '../lib/friendsEmptyState.js'
import {
  getMapSearchFeedback,
  shouldShowMapSearchFeedback,
} from '../lib/mapSearchFeedback.js'
import './Map.css'

const RADAR_RATE_LIMIT_MESSAGE =
  "You're searching a little quickly. Please wait a moment, then try again."
const LOCATION_UPDATE_INTERVAL_MS = 6000
const RADAR_RING_SCALE = new Map([
  [50, 0.52],
  [100, 0.7],
  [200, 1],
])

function isRadarCreator(creator) {
  return creator &&
    (typeof creator.id === 'number' || typeof creator.id === 'string') &&
    typeof creator.businessName === 'string' &&
    typeof creator.username === 'string' &&
    typeof creator.category === 'string' &&
    typeof creator.photoUrl === 'string' &&
    Number.isSafeInteger(creator.availableUntil) &&
    creator.availableUntil > Date.now() &&
    RADAR_RING_SCALE.has(creator.distance) &&
    (!Number.isFinite(creator.angle) ||
      (creator.angle >= 0 && creator.angle < 360))
}

function isRadarStudent(student) {
  return student &&
    typeof student.id === 'number' &&
    student.roleBadge === 'Student' &&
    typeof student.displayName === 'string' &&
    typeof student.username === 'string' &&
    (student.photoUrl === null || typeof student.photoUrl === 'string') &&
    RADAR_RING_SCALE.has(student.ringBand)
}

function mapStudentForDisplay(student) {
  return {
    ...student,
    name: student.displayName,
    distance: student.ringBand,
  }
}

function refreshSelectedUser(selected, foundUsers) {
  if (!selected) return null
  const fresh = foundUsers.find((nearbyUser) => nearbyUser.id === selected.id)
  if (fresh) return fresh
  return selected.gone === true ? selected : { id: selected.id, gone: true }
}

function overlaps(first, second) {
  return first.left < second.right &&
    first.right > second.left &&
    first.top < second.bottom &&
    first.bottom > second.top
}

function getLocalRect(element, containerRect, margin) {
  if (!element) return null
  const rect = element.getBoundingClientRect()
  return {
    left: rect.left - containerRect.left - margin,
    top: rect.top - containerRect.top - margin,
    right: rect.right - containerRect.left + margin,
    bottom: rect.bottom - containerRect.top + margin,
  }
}

function stableAngle(creator) {
  if (Number.isFinite(creator.angle)) return creator.angle
  const text = String(creator.id)
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0
  }
  return hash % 360
}

function radiusForDistance(distance, maxRadius) {
  return maxRadius * RADAR_RING_SCALE.get(distance)
}

function layoutNearbyAvatars(creators, canvas, createButton, navigationBar, findButton) {
  const bounds = canvas.getBoundingClientRect()
  const width = bounds.width
  const height = bounds.height
  const centerX = width / 2
  const centerY = height * 0.62
  const maxRadius = Math.min(width * 0.42, 150)
  const createButtonBounds = getLocalRect(createButton, bounds, 16)
  const navigationBounds = getLocalRect(navigationBar, bounds, 8)
  const findButtonBounds = getLocalRect(findButton, bounds, 14)
  const placedAreas = []
  const positions = {}

  for (const creator of creators) {
    const radius = radiusForDistance(creator.distance, maxRadius)
    const firstAngle = stableAngle(creator)
    const angles = [firstAngle]
    for (let offset = 5; offset <= 180; offset += 5) {
      angles.push(firstAngle + offset, firstAngle - offset)
    }

    let bestCandidate = null
    for (const angle of angles) {
      const radians = angle * Math.PI / 180
      const x = centerX + Math.cos(radians) * radius
      const y = centerY + Math.sin(radians) * radius
      const area = { left: x - 34, right: x + 34, top: y - 28, bottom: y + 44 }
      if (area.left < 8 || area.right > width - 8 ||
          area.top < 8 || area.bottom > height - 8 ||
          (createButtonBounds && overlaps(area, createButtonBounds)) ||
          (findButtonBounds && overlaps(area, findButtonBounds))) {
        continue
      }

      if (!bestCandidate) bestCandidate = { x, y, area }
      if (navigationBounds && overlaps(area, navigationBounds)) continue
      if (placedAreas.some((placed) => overlaps(area, placed))) continue
      bestCandidate = { x, y, area }
      break
    }

    if (bestCandidate) {
      positions[creator.id] = {
        left: bestCandidate.x,
        top: bestCandidate.y,
        xRatio: bestCandidate.x / width,
        yRatio: bestCandidate.y / height,
      }
      placedAreas.push(bestCandidate.area)
    }
  }

  return positions
}

function Icon({ name, size = 24 }) {
  const sharedProps = {
    'aria-hidden': true,
    fill: 'none',
    height: size,
    stroke: 'currentColor',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    strokeWidth: 2,
    viewBox: '0 0 24 24',
    width: size,
  }

  const paths = {
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
    camera: <><path d="M4 8.5h3l1.5-2h7l1.5 2h3A1.5 1.5 0 0 1 21.5 10v9A1.5 1.5 0 0 1 20 20.5H4A1.5 1.5 0 0 1 2.5 19v-9A1.5 1.5 0 0 1 4 8.5Z" /><circle cx="12" cy="14" r="4" /></>,
    map: <><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z" /><path d="M9 3v15m6-12v15" /></>,
    discovery: <><circle cx="12" cy="12" r="9" /><path d="m15.8 8.2-2.5 5.1-5.1 2.5 2.5-5.1 5.1-2.5Z" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    chat: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l-2 2v-6a7.5 7.5 0 1 1 17-3.5Z" /></>,
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M5 21a7 7 0 0 1 14 0" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    eyeOff: <><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A10.7 10.7 0 0 1 12 5c5.5 0 9 7 9 7a14.7 14.7 0 0 1-3.1 3.8M6.2 6.2C3.9 7.8 3 12 3 12s3.5 7 9 7a9.5 9.5 0 0 0 3-.5" /></>,
    userPlus: <><circle cx="9" cy="8" r="3.5" /><path d="M3 20a6 6 0 0 1 12 0M19 8v6m-3-3h6" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.5 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.5-3" /></>,
  }

  return <svg {...sharedProps}>{paths[name]}</svg>
}

const navigation = [
  { label: 'Map', icon: 'map' },
  { label: 'Discover', icon: 'discovery' },
  { label: 'Create post', icon: 'plus' },
  { label: 'Chat', icon: 'chat' },
  { label: 'Profile', icon: 'profile' },
]

export default function MapPage() {
  const { user, refreshSession } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const canvasRef = useRef(null)
  const createButtonRef = useRef(null)
  const navigationRef = useRef(null)
  const findButtonRef = useRef(null)
  const socketRef = useRef(null)
  const refreshSessionRef = useRef(refreshSession)
  refreshSessionRef.current = refreshSession
  const selectedAvatarRef = useRef(null)
  const mapUserCardWasOpenRef = useRef(false)
  const watchIdRef = useRef(null)
  const positionRef = useRef(null)
  const locationConsentRef = useRef(false)
  const lastSentAtRef = useRef(0)
  const lastFallbackAtRef = useRef(0)
  const radarRadiusRef = useRef(null)
  const radarSearchIdRef = useRef(null)
  const sendPositionRef = useRef(null)
  const fallbackRef = useRef(null)
  const startWatchRef = useRef(null)
  const handleRadarResultsRef = useRef(null)
  const requestNextRadiusRef = useRef(null)
  const searchFeedbackPendingRef = useRef(false)
  const searchRecoveryPendingRef = useRef(false)
  const [query, setQuery] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [isSearchFocused, setIsSearchFocused] = useState(false)
  const [creators, setCreators] = useState([])
  const [mapFilter, setMapFilter] = useState('all')
  const [avatarPositions, setAvatarPositions] = useState({})
  const [locationNotice, setLocationNotice] = useState('')
  const [radarFeedback, setRadarFeedback] = useState(null)
  const [selectedUser, setSelectedUser] = useState(null)
  const [reportingProfileId, setReportingProfileId] = useState(null)
  const [blockTarget, setBlockTarget] = useState(null)
  const [blockBusy, setBlockBusy] = useState(false)
  const [blockError, setBlockError] = useState('')
  const [pendingFriendRequests, setPendingFriendRequests] = useState(0)
  const [friendCount, setFriendCount] = useState(null)
  const [radarSearchCompleted, setRadarSearchCompleted] = useState(false)
  const [showPymkHint, setShowPymkHint] = useState(false)
  const [isProfileOpen, setIsProfileOpen] = useState(
    () => Boolean(location.state?.openProfile),
  )
  const [isChatOpen, setIsChatOpen] = useState(false)
  const [isFeedOpen, setIsFeedOpen] = useState(false)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [isSharingOpen, setIsSharingOpen] = useState(
    () => Boolean(location.state?.openSharing),
  )
  const [feedRefreshKey, setFeedRefreshKey] = useState(0)
  const [chatPeer, setChatPeer] = useState(null)
  const [bookingCreator, setBookingCreator] = useState(null)
  const [notice, setNotice] = useState('')
  const [availabilityNotice, setAvailabilityNotice] = useState('')
  const [sharingError, setSharingError] = useState('')
  const [sharingBusy, setSharingBusy] = useState(false)
  const [isPageHidden, setIsPageHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  )

  useEffect(() => {
    if (!availabilityNotice) return undefined
    const timer = window.setTimeout(() => setAvailabilityNotice(''), 5000)
    return () => window.clearTimeout(timer)
  }, [availabilityNotice])

  useEffect(() => {
    if (!radarFeedback) return undefined
    const timer = window.setTimeout(() => setRadarFeedback(null), 5000)
    return () => window.clearTimeout(timer)
  }, [radarFeedback])

  const refreshPendingFriendRequests = useCallback(async () => {
    if (user?.activeIdentity?.type !== 'personal' || user?.emailVerified !== true) {
      return
    }
    try {
      const data = await requestJson('/api/friends')
      setFriendCount(Array.isArray(data?.friends) ? data.friends.length : null)
      setPendingFriendRequests(Array.isArray(data?.incomingRequests)
        ? data.incomingRequests.length
        : 0)
    } catch {
      // The badge is optional; leave the last known count in place.
    }
  }, [user?.activeIdentity?.type, user?.emailVerified])

  const pendingFriendRequestCount = user?.activeIdentity?.type === 'personal' &&
    user?.emailVerified === true
    ? pendingFriendRequests
    : 0

  useEffect(() => {
    if (user?.activeIdentity?.type !== 'personal' || user?.emailVerified !== true) {
      return undefined
    }
    let active = true
    requestJson('/api/friends')
      .then((data) => {
        if (!active) return
        setFriendCount(Array.isArray(data?.friends) ? data.friends.length : null)
        setPendingFriendRequests(Array.isArray(data?.incomingRequests)
          ? data.incomingRequests.length
          : 0)
      })
      .catch(() => {
        // The badge is optional; leave the last known count in place.
      })
    return () => { active = false }
  }, [user?.activeIdentity?.type, user?.emailVerified, isProfileOpen])

  useEffect(() => {
    if (user?.activeIdentity?.type !== 'personal' || user?.emailVerified !== true) {
      return undefined
    }
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshPendingFriendRequests()
    }, 30000)
    return () => window.clearInterval(intervalId)
  }, [refreshPendingFriendRequests, user?.activeIdentity?.type, user?.emailVerified])

  useEffect(() => {
    // A zero-result search gets a short, self-dismissing suggestion instead of
    // a permanent banner under the filters. It re-arms on the next empty search
    // and hides immediately when someone is found or a new search starts.
    if (!radarSearchCompleted || isSearching || creators.length > 0) {
      setShowPymkHint(false)
      return undefined
    }
    setShowPymkHint(true)
    const timeout = window.setTimeout(() => setShowPymkHint(false), 6000)
    return () => window.clearTimeout(timeout)
  }, [radarSearchCompleted, isSearching, creators.length])

  useEffect(() => {
    function handleVisibilityChange() {
      setIsPageHidden(document.hidden)
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [])

  const visibleUsers = useMemo(
    () => filterNearbyUsers(creators, query, mapFilter),
    [creators, mapFilter, query],
  )
  const positionedUsers = useMemo(
    () => visibleUsers.filter((creator) => avatarPositions[creator.id]),
    [avatarPositions, visibleUsers],
  )

  useEffect(() => {
    if (selectedUser) {
      mapUserCardWasOpenRef.current = true
      return
    }
    if (mapUserCardWasOpenRef.current) {
      mapUserCardWasOpenRef.current = false
      if (selectedAvatarRef.current?.isConnected) {
        selectedAvatarRef.current.focus()
      }
      selectedAvatarRef.current = null
    }
  }, [selectedUser])

  useEffect(() => {
    if (!location.state?.openProfile) return
    navigate(location.pathname, { replace: true, state: null })
  }, [location.pathname, location.state, navigate])

  useEffect(() => {
    fallbackRef.current = async (position) => {
      const now = Date.now()
      if (now - lastFallbackAtRef.current < 6000) return
      lastFallbackAtRef.current = now
      radarSearchIdRef.current = null
      try {
        const response = await fetch('/find-expanding', {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            latitude: position.lat,
            longitude: position.lng,
            start: 50,
            max: 200,
            filter: 'all',
          }),
        })
        const data = await response.json().catch(() => null)
        if (response.status === 429) {
          if (searchFeedbackPendingRef.current) {
            setLocationNotice(RADAR_RATE_LIMIT_MESSAGE)
            setIsSearching(false)
          }
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
          return
        }
        if (response.status >= 500) {
          if (searchFeedbackPendingRef.current) {
            setLocationNotice('')
            setRadarFeedback({ status: 'network-error' })
            setIsSearching(false)
            searchFeedbackPendingRef.current = false
            searchRecoveryPendingRef.current = true
          }
          return
        }
        if (!response.ok || !Array.isArray(data?.photographers) ||
            !Array.isArray(data?.students) ||
            data.filter !== 'all') {
          throw new Error(data?.error || 'Could not load nearby people. Try again.')
        }

        const foundUsers = [
          ...data.photographers.filter(isRadarCreator),
          ...data.students.filter(isRadarStudent).map(mapStudentForDisplay),
        ]
        setCreators(foundUsers)
        setSelectedUser((selected) => refreshSelectedUser(selected, foundUsers))
        radarRadiusRef.current = data.radiusUsed || 200
        if (shouldShowMapSearchFeedback({
          isSearchResult: true,
          searchPending: searchFeedbackPendingRef.current,
          recoveryPending: searchRecoveryPendingRef.current,
        })) {
          setLocationNotice('')
          setRadarFeedback(foundUsers.length
            ? { status: 'success', count: foundUsers.length }
            : { status: 'no-results' })
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
        }
        setRadarSearchCompleted(true)
        setIsSearching(false)
      } catch (error) {
        if (error instanceof TypeError && searchFeedbackPendingRef.current) {
          setLocationNotice('')
          setRadarFeedback({ status: 'network-error' })
          setIsSearching(false)
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = true
        } else if (searchFeedbackPendingRef.current) {
          setLocationNotice(error.message)
          setIsSearching(false)
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
        }
      }
    }

    requestNextRadiusRef.current = (radius) => {
      if (radius >= 200) {
        if (shouldShowMapSearchFeedback({
          isSearchResult: true,
          searchPending: searchFeedbackPendingRef.current,
          recoveryPending: searchRecoveryPendingRef.current,
        })) {
          setLocationNotice('')
          setRadarFeedback({ status: 'no-results' })
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
        }
        setRadarSearchCompleted(true)
        setIsSearching(false)
        return
      }
      const nextRadius = radius * 2
      radarRadiusRef.current = nextRadius
      setIsSearching(true)
      setLocationNotice(`Checking within ${nextRadius} m…`)
      socketRef.current?.emit('radar:query', {
        radius: nextRadius,
        filter: 'all',
        searchId: radarSearchIdRef.current,
      })
    }

    handleRadarResultsRef.current = (data, isSearchResult = true) => {
      if (!data || !Array.isArray(data.creators) ||
          !Array.isArray(data.students) ||
          data.filter !== 'all' ||
          ![50, 100, 200].includes(data.radius)) return
      if (isSearchResult && data.radius === 50 &&
          typeof data.searchId === 'string') {
        radarSearchIdRef.current = data.searchId
      } else if (data.searchId !== radarSearchIdRef.current) {
        return
      }

      const foundUsers = [
        ...data.creators.filter(isRadarCreator),
        ...data.students.filter(isRadarStudent).map(mapStudentForDisplay),
      ]
      setCreators(foundUsers)
      setSelectedUser((selected) => refreshSelectedUser(selected, foundUsers))
      radarRadiusRef.current = data.radius
      if (!isSearchResult) return
      if (foundUsers.length) {
        if (shouldShowMapSearchFeedback({
          isSearchResult: true,
          searchPending: searchFeedbackPendingRef.current,
          recoveryPending: searchRecoveryPendingRef.current,
        })) {
          setLocationNotice('')
          setRadarFeedback({ status: 'success', count: foundUsers.length })
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
        }
        setRadarSearchCompleted(true)
        setIsSearching(false)
      } else {
        requestNextRadiusRef.current?.(data.radius)
      }
    }

    sendPositionRef.current = () => {
      const position = positionRef.current
      if (!position || !locationConsentRef.current ||
          document.visibilityState === 'hidden') return

      const socket = socketRef.current
      if (!socket?.connected) {
        fallbackRef.current?.(position)
        return
      }

      const now = Date.now()
      if (now - lastSentAtRef.current < LOCATION_UPDATE_INTERVAL_MS) return
      lastSentAtRef.current = now
      socket.emit('location:update', {
        latitude: position.lat,
        longitude: position.lng,
        accuracy: position.accuracy,
      }, (result) => {
        // A throttled location update (5s server throttle) must not cancel
        // the search: fall through and query with the last known socket
        // location. Search-request errors (radar:error) handle failures.
        if (!result?.ok && result?.code !== 'RATE_LIMITED') {
          setLocationNotice(result?.error || 'Could not update your location.')
          setIsSearching(false)
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
          return
        }
        if (radarRadiusRef.current === null) {
          radarRadiusRef.current = 50
          radarSearchIdRef.current = null
          socket.emit('radar:query', {
            radius: 50,
            filter: 'all',
          })
        }
      })
    }

    startWatchRef.current = () => {
      if (!locationConsentRef.current || watchIdRef.current !== null) return
      if (!navigator.geolocation) {
        locationConsentRef.current = false
        setLocationNotice('Location is not available in this browser. You can continue without radar.')
        setIsSearching(false)
        searchFeedbackPendingRef.current = false
        searchRecoveryPendingRef.current = false
        return
      }

      try {
        watchIdRef.current = navigator.geolocation.watchPosition(({ coords }) => {
          positionRef.current = {
            lat: coords.latitude,
            lng: coords.longitude,
            accuracy: coords.accuracy,
          }
          sendPositionRef.current?.()
        }, (error) => {
          const message = error.code === error.PERMISSION_DENIED
            ? 'Location permission was denied. You can continue without radar, or allow location and try again.'
            : error.code === error.POSITION_UNAVAILABLE
              ? 'Your location is unavailable right now. You can continue without radar and try again later.'
              : 'Location lookup timed out. Check your connection and try again.'
          locationConsentRef.current = false
          positionRef.current = null
          radarRadiusRef.current = null
          if (watchIdRef.current !== null) {
            navigator.geolocation.clearWatch(watchIdRef.current)
            watchIdRef.current = null
          }
          socketRef.current?.emit('location:pause')
          setLocationNotice(message)
          setIsSearching(false)
          searchFeedbackPendingRef.current = false
          searchRecoveryPendingRef.current = false
        }, {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 15000,
        })
      } catch (error) {
        locationConsentRef.current = false
        setLocationNotice(error instanceof Error
          ? `Location could not be started: ${error.message}`
          : 'Location could not be started. You can continue without radar.')
        setIsSearching(false)
        searchFeedbackPendingRef.current = false
        searchRecoveryPendingRef.current = false
      }
    }

    return () => {
      fallbackRef.current = null
      requestNextRadiusRef.current = null
      handleRadarResultsRef.current = null
      sendPositionRef.current = null
      startWatchRef.current = null
    }
  }, [])

  useEffect(() => {
    function updateAvatarPositions() {
      if (!canvasRef.current) return
      setAvatarPositions(layoutNearbyAvatars(
        visibleUsers,
        canvasRef.current,
        createButtonRef.current,
        navigationRef.current,
        findButtonRef.current,
      ))
    }

    updateAvatarPositions()
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(updateAvatarPositions)
    if (canvasRef.current) observer?.observe(canvasRef.current)
    if (createButtonRef.current) observer?.observe(createButtonRef.current)
    if (navigationRef.current) observer?.observe(navigationRef.current)
    if (findButtonRef.current) observer?.observe(findButtonRef.current)
    window.addEventListener('resize', updateAvatarPositions)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', updateAvatarPositions)
    }
  }, [visibleUsers])

  useEffect(() => {
    const socket = io({ autoConnect: false, withCredentials: true })
    socketRef.current = socket

    socket.on('connect', () => {
      if (locationConsentRef.current && positionRef.current) {
        radarRadiusRef.current = null
        radarSearchIdRef.current = null
        sendPositionRef.current?.()
      }
    })
    socket.on('disconnect', (reason) => {
      radarRadiusRef.current = null
      radarSearchIdRef.current = null
      if (reason !== 'io server disconnect' && reason !== 'io client disconnect' &&
          locationConsentRef.current && positionRef.current) {
        fallbackRef.current?.(positionRef.current)
      }
    })
    socket.on('connect_error', () => {
      if (locationConsentRef.current && positionRef.current) {
        fallbackRef.current?.(positionRef.current)
      }
    })
    socket.on('radar:results', (data) =>
      handleRadarResultsRef.current?.(data, true))
    socket.on('radar:update', (data) =>
      handleRadarResultsRef.current?.(data, false))
    socket.on('availability:expired', () => {
      setAvailabilityNotice('Your Creator availability ended.')
      refreshSessionRef.current().catch((error) => {
        setSharingError(getErrorMessage(error, 'Could not refresh Creator availability.'))
      })
    })
    socket.on('radar:error', (data) => {
      if (data?.code === 'LOCATION_REQUIRED') {
        radarRadiusRef.current = null
        sendPositionRef.current?.()
        return
      }
      setLocationNotice(data?.code === 'RATE_LIMITED'
        ? RADAR_RATE_LIMIT_MESSAGE
        : data?.error || 'Nearby search could not be completed.')
      setRadarSearchCompleted(false)
      setIsSearching(false)
      searchFeedbackPendingRef.current = false
      searchRecoveryPendingRef.current = false
    })

    function handleVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        if (!locationConsentRef.current && watchIdRef.current === null) return
        if (watchIdRef.current !== null && navigator.geolocation) {
          navigator.geolocation.clearWatch(watchIdRef.current)
          watchIdRef.current = null
        }
        positionRef.current = null
        radarRadiusRef.current = null
        socket.emit('location:pause')
        setLocationNotice('Radar paused while the app is in the background.')
        setIsSearching(false)
      } else {
        setLocationNotice((notice) => (
          notice === 'Radar paused while the app is in the background.' ? '' : notice
        ))
        if (locationConsentRef.current) {
          startWatchRef.current?.()
        }
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    const positionTimer = window.setInterval(() => {
      sendPositionRef.current?.()
    }, 1000)
    socket.connect()

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.clearInterval(positionTimer)
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current)
        watchIdRef.current = null
      }
      locationConsentRef.current = false
      positionRef.current = null
      socket.emit('radar:stop')
      socket.disconnect()
      socketRef.current = null
    }
  }, [])

  useEffect(() => {
    const expiresAt = user?.personalSharingExpiresAt
    if (user?.personalSharingMode !== 'friends' ||
        !Number.isSafeInteger(expiresAt)) return undefined
    const timeout = window.setTimeout(
      () => { void refreshSession() },
      Math.max(0, expiresAt - Date.now()) + 250,
    )
    return () => window.clearTimeout(timeout)
  }, [refreshSession, user?.personalSharingExpiresAt, user?.personalSharingMode])

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setSelectedUser(null)
        setIsProfileOpen(false)
        setIsFeedOpen(false)
        setIsCreateOpen(false)
        setBookingCreator(null)
        setNotice('')
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  function findNearbyCreators() {
    if (!user?.emailVerified) {
      setLocationNotice('Verify your email to use nearby radar. You can continue browsing.')
      setIsSearching(false)
      searchFeedbackPendingRef.current = false
      searchRecoveryPendingRef.current = false
      return
    }
    // Replace any stale error with the location explanation (set before
    // the watch starts, so it is on screen before the browser permission
    // prompt appears); the searching feedback takes precedence over this
    // notice while isSearching is true, so a previous attempt's message
    // never shows after a tap.
    setLocationNotice('Your location is used only to calculate rounded nearby distances.')
    setCreators([])
    setSelectedUser(null)
    setIsSearching(true)
    setRadarFeedback(null)
    setRadarSearchCompleted(false)
    searchFeedbackPendingRef.current = true
    searchRecoveryPendingRef.current = false
    if (locationConsentRef.current && positionRef.current) {
      const position = positionRef.current
      radarRadiusRef.current = null
      radarSearchIdRef.current = null
      lastFallbackAtRef.current = 0
      if (socketRef.current?.connected) {
        lastSentAtRef.current = 0
        sendPositionRef.current?.()
      } else {
        fallbackRef.current?.(position)
      }
      return
    }
    locationConsentRef.current = true
    positionRef.current = null
    radarRadiusRef.current = null
    lastFallbackAtRef.current = 0
    startWatchRef.current?.()
  }

  function selectMapFilter(nextFilter) {
    // Filter pills only narrow the results that are already loaded. They
    // never start a search, spend radar quota, or prompt for location.
    setMapFilter(nextFilter)
    setSelectedUser((selected) => {
      if (!selected) return null
      const isCreator = Boolean(selected.businessName)
      if (nextFilter === 'creators' && !isCreator) return null
      if (nextFilter === 'friends' && isCreator) return null
      return selected
    })
  }

  async function confirmBlockTarget() {
    if (!blockTarget || blockBusy) return
    const target = blockTarget
    const targetName = target.businessName || target.name || 'this person'
    setBlockBusy(true)
    setBlockError('')
    try {
      await requestJson('/api/settings/blocks', {
        method: 'POST',
        body: JSON.stringify({ identityId: target.id }),
      })
      setCreators((current) => current.filter((person) => person.id !== target.id))
      setSelectedUser((selected) => (selected?.id === target.id ? null : selected))
      setChatPeer((peer) => (peer?.id === target.id ? null : peer))
      setBlockTarget(null)
      setNotice(`You blocked ${targetName}.`)
      void refreshPendingFriendRequests()
    } catch (error) {
      setBlockError(getErrorMessage(error, 'Could not block this person.'))
    } finally {
      setBlockBusy(false)
    }
  }

  async function updatePersonalSharing(mode, duration) {
    setSharingError('')
    setSharingBusy(true)
    try {
      await requestJson('/api/map-sharing', {
        method: 'POST',
        body: JSON.stringify({ mode, ...(duration ? { duration } : {}) }),
      })
      const session = await refreshSession()
      if (!session.authenticated) {
        throw new Error('Your sharing changed, but your session could not be refreshed.')
      }
    } catch (error) {
      setSharingError(getErrorMessage(error, 'Could not update map sharing.'))
    } finally {
      setSharingBusy(false)
    }
  }

  async function makeCreatorHidden() {
    await updateCreatorAvailability(false)
  }

  async function updateCreatorAvailability(available, duration, extend = false) {
    setSharingError('')
    setSharingBusy(true)
    try {
      await requestJson('/api/availability', {
        method: 'POST',
        body: JSON.stringify({
          available,
          ...(available ? { duration, ...(extend ? { extend: true } : {}) } : {}),
        }),
      })
      const session = await refreshSession()
      if (!session.authenticated) {
        throw new Error('Your availability changed, but your session could not be refreshed.')
      }
      setAvailabilityNotice('')
    } catch (error) {
      setSharingError(getErrorMessage(error, 'Could not update Creator availability.'))
    } finally {
      setSharingBusy(false)
    }
  }

  function handleNavigation(label) {
    setNotice('')
    setSelectedUser(null)
    if (label === 'Map') {
      setIsProfileOpen(false)
      setIsChatOpen(false)
      setIsFeedOpen(false)
      setIsCreateOpen(false)
      setBookingCreator(null)
      return
    }
    if (label === 'Profile') {
      setIsChatOpen(false)
      setIsFeedOpen(false)
      setIsCreateOpen(false)
      setBookingCreator(null)
      setIsProfileOpen(true)
      return
    }
    if (label === 'Chat') {
      setIsProfileOpen(false)
      setIsFeedOpen(false)
      setIsCreateOpen(false)
      setBookingCreator(null)
      setIsChatOpen(true)
      setChatPeer(null)
      return
    }
    if (label === 'Discover') {
      setSelectedUser(null)
      setIsProfileOpen(false)
      setIsChatOpen(false)
      setIsCreateOpen(false)
      setBookingCreator(null)
      setIsFeedOpen(true)
      return
    }
    if (label === 'Create post') {
      setIsProfileOpen(false)
      setIsChatOpen(false)
      setIsFeedOpen(false)
      setIsCreateOpen(true)
      setBookingCreator(null)
      return
    }
    setIsProfileOpen(false)
    setIsChatOpen(false)
    setIsFeedOpen(false)
    setIsCreateOpen(false)
    setBookingCreator(null)
    setNotice(`${label} will be available in a later step.`)
  }

  async function handleIdentityChanged() {
    const session = await refreshSession()
    if (!session.authenticated) {
      throw new Error('Your profile changed, but the session could not be refreshed.')
    }
    setCreators([])
    setSelectedUser(null)
    radarRadiusRef.current = null
    radarSearchIdRef.current = null
    socketRef.current?.disconnect()
    socketRef.current?.connect()
    return session
  }

  const activeIdentity = user?.activeIdentity
  const activeName = activeIdentity?.type === 'creator'
    ? user?.creatorProfile?.businessName || activeIdentity?.businessName
    : activeIdentity?.name || user?.username
  const activePhotoUrl = activeIdentity?.type === 'creator'
    ? user?.creatorProfile?.profilePhotoUrl || activeIdentity?.profilePhotoUrl
    : activeIdentity?.photoUrl
  const personalVisible = user?.personalSharingMode === 'friends' &&
    user?.emailVerified === true &&
    Number.isSafeInteger(user?.personalSharingExpiresAt) &&
    user.personalSharingExpiresAt > Date.now()
  const sharingEndsAt = user?.personalSharingExpiresAt
    ? new Date(user.personalSharingExpiresAt)
      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      // Keep "5:34 PM" together so the wrapped bar never strands "PM" alone.
      .replace(/\s+/g, ' ')
    : ''
  const personalSharingActive = personalVisible &&
    user?.activeIdentity?.type === 'personal'
  const creatorAvailable = user?.activeIdentity?.type === 'creator' &&
    user?.creatorProfile?.available === true &&
    Number.isFinite(user?.creatorProfile?.availableUntil) &&
    user.creatorProfile.availableUntil > Date.now()
  const hasTopBar = personalSharingActive || creatorAvailable
  const hiddenStatus = user?.activeIdentity?.type === 'personal'
    ? !personalVisible
    : user?.activeIdentity?.type === 'creator'
      ? !creatorAvailable
      : false
  const friendsEmptyState = user?.activeIdentity?.type === 'personal' &&
    mapFilter === 'friends'
    ? getFriendsFilterEmptyState({
      isSharingActive: personalVisible,
      friendCount,
      nearbyFriendCount: filterNearbyUsers(creators, '', 'friends').length,
      radarSearchCompleted,
      isSearching,
      isSearchActive: Boolean(query.trim()),
    })
    : null
  const mapSearchFeedback = getMapSearchFeedback(
    isSearching ? { status: 'searching' } : radarFeedback,
  )
  return (
    <main
      className={`map-screen${selectedUser || isProfileOpen || isChatOpen
        || isFeedOpen || isCreateOpen || bookingCreator ? ' map-screen--panel-open'
        : ''}${isFeedOpen ? ' map-screen--discovery-active' : ''}${isProfileOpen
          ? ' map-screen--profile-active'
          : ''}${isChatOpen ? ' map-screen--chat-active' : ''}${isPageHidden
          ? ' map-screen--page-hidden' : ''}${hasTopBar ? ' map-screen--top-bar' : ''}`}
    >
      {hasTopBar && (
        <div className={`map-top-bar${creatorAvailable ? ' map-top-bar--available' : ''}`}>
          <span className="map-top-bar__dot" aria-hidden="true" />
          <p className="map-top-bar__text" role="status" aria-live="polite">
            {creatorAvailable
              ? "You're visible to everyone as a creator"
              : `You're visible to friends${sharingEndsAt ? ` · until ${sharingEndsAt}` : ''}`}
          </p>
          <button
            aria-label={creatorAvailable
              ? 'Hide Creator from the Map'
              : 'Stop sharing with friends'}
            className="map-top-bar__stop"
            disabled={sharingBusy}
            onClick={() => {
              if (creatorAvailable) {
                void makeCreatorHidden()
              } else {
                void updatePersonalSharing('ghost')
              }
            }}
            type="button"
          >
            Hide
          </button>
        </div>
      )}

      <div
        className="map-canvas campus-map-bg"
        ref={canvasRef}
        role="region"
        aria-label="Map showing nearby people"
        onClick={(event) => {
          if (!selectedUser ||
              (event.target instanceof Element && event.target.closest('.map-avatar'))) {
            return
          }
          setSelectedUser(null)
        }}
      >
        <div className={`map-radar${isSearching || isSearchFocused ? ' map-radar--searching' : ''}`} aria-hidden="true">
          {(isSearching || isSearchFocused) && <span className="map-radar__pulse" />}
          <span className="map-radar__ring map-radar__ring--outer">
            <span className="map-radar__label">200 m</span>
          </span>
          <span className="map-radar__ring map-radar__ring--middle">
            <span className="map-radar__label">100 m</span>
          </span>
          <span className="map-radar__ring map-radar__ring--inner">
            <span className="map-radar__label">50 m</span>
          </span>
        </div>

        {selectedUser && avatarPositions[selectedUser.id] && (
          <svg
            aria-hidden="true"
            className="map-selected-link"
            preserveAspectRatio="none"
            viewBox="0 0 100 100"
          >
            <path
              d={`M 50 62 Q ${(50 + avatarPositions[selectedUser.id].xRatio * 100) / 2} ${(62 + avatarPositions[selectedUser.id].yRatio * 100) / 2 - 7} ${avatarPositions[selectedUser.id].xRatio * 100} ${avatarPositions[selectedUser.id].yRatio * 100}`}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}

        <div className="map-you" role="img" aria-label={`Your location as ${activeName || 'your profile'}`}>
          <Avatar
            className="map-you__avatar"
            name={activeName}
            photoUrl={activePhotoUrl}
            role={activeIdentity?.type === 'creator' ? 'creator' : 'student'}
          />
        </div>

        {positionedUsers.map((user) => (
          <button
            aria-label={`View ${user.businessName ? 'Creator' : 'Student'} ${user.businessName || user.name}, within ${user.distance} meters`}
            aria-pressed={selectedUser?.id === user.id}
            className={`map-avatar map-avatar--${user.businessName ? 'creator' : 'student'}${selectedUser?.id === user.id ? ' is-selected' : ''}`}
            key={user.id}
            style={{
              left: avatarPositions[user.id].left,
              top: avatarPositions[user.id].top,
            }}
            onClick={(event) => {
              selectedAvatarRef.current = event.currentTarget
              setNotice('')
              setIsProfileOpen(false)
              // Tapping an avatar always keeps that person's info open. Repeated
              // taps must not toggle the peek card away; close it with ×, Esc,
              // or by tapping the map background.
              setSelectedUser(user)
            }}
            type="button"
          >
            <Avatar
              className="map-avatar__photo"
              identity={user}
              name={user.businessName || user.name}
              role={user.businessName ? 'creator' : 'student'}
            />
            {user.businessName && (
              <span className="map-avatar__badge" aria-hidden="true">
                <Icon name="camera" size={12} />
              </span>
            )}
            {!user.businessName && user.roleBadge && (
              <span
                className="map-avatar__badge map-avatar__badge--student"
                aria-hidden="true"
              >S</span>
            )}
          </button>
        ))}
      </div>

      <div className="map-header">
        <label className="map-search">
          <Icon name="search" size={22} />
          <span className="sr-only">Search nearby creators and friends by username</span>
          <span className="map-search__field">
            <input
              onBlur={() => setIsSearchFocused(false)}
              onChange={(event) => {
                setQuery(event.target.value)
                setSelectedUser(null)
                setNotice('')
              }}
              onFocus={() => setIsSearchFocused(true)}
              placeholder={query ? 'Search for creator / friend' : undefined}
              type="search"
              value={query}
            />
            {!query && (
              <span aria-hidden="true" className="map-search__placeholder">
                <span className="map-search__placeholder-scroll">
                  <span>Search for creator / friend</span>
                  <span>Search for creator / friend</span>
                </span>
              </span>
            )}
          </span>
        </label>
        {hiddenStatus && (
          <button
            aria-label="Visibility is hidden. Change who can see you."
            className="map-hidden-chip"
            onClick={() => setIsSharingOpen(true)}
            type="button"
          >
            <svg
              aria-hidden="true"
              className="map-hidden-chip__eye"
              fill="none"
              height="16"
              viewBox="0 0 24 24"
              width="16"
            >
              <path
                d="M3 3l18 18M10.58 10.58a2 2 0 102.83 2.83M9.88 5.09A9.77 9.77 0 0112 4.86c5 0 9.27 3.11 11 7.5a11.83 11.83 0 01-4.13 5.19M6.61 6.61A11.82 11.82 0 001 12.36c1.73 4.39 6 7.5 11 7.5a9.77 9.77 0 005.12-1.45"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.8"
              />
            </svg>
            <span>Hidden</span>
            <span className="map-hidden-chip__action">Change</span>
          </button>
        )}
      </div>

      <section className="map-find-panel" aria-label="Nearby map filters">
        <div className="map-filter-chips" aria-label="Nearby profile filters">
          {[
            ['all', 'All Nearby'],
            ['creators', 'Creators'],
            ['friends', 'Friends'],
          ].map(([value, label]) => (
            <button
              aria-pressed={mapFilter === value}
              className={mapFilter === value ? 'is-active' : ''}
              key={value}
              onClick={() => selectMapFilter(value)}
              type="button"
            >{label}</button>
          ))}
        </div>
        {user?.needsEmailVerification && (
          <EmailVerificationNotice email={user.email} />
        )}
        {friendsEmptyState && (
          <div className="map-friends-empty-card" role="status">
            <p className="map-friends-empty-card__message">
              <span className="map-friends-empty-card__icon">
                <Icon name={friendsEmptyState.icon} size={20} />
              </span>
              <span>{friendsEmptyState.message}</span>
            </p>
            <button
              className="map-friends-empty-card__button"
              onClick={() => {
                if (friendsEmptyState.action === 'sharing') {
                  setIsSharingOpen(true)
                } else if (friendsEmptyState.action === 'find-friends') {
                  navigate('/friends', { state: { from: 'map' } })
                } else {
                  findNearbyCreators()
                }
              }}
              type="button"
            >
              <Icon name={friendsEmptyState.icon} size={18} />
              <span>{friendsEmptyState.buttonLabel}</span>
            </button>
          </div>
        )}
        {showPymkHint && visibleUsers.length === 0 && !isSearching && (
          <button
            className="map-pymk-hint"
            onClick={() => {
              setShowPymkHint(false)
              setIsFeedOpen(true)
            }}
            type="button"
          >
            No one nearby yet — see people you may know in Discover (mutual friends only, not your location)
          </button>
        )}
        {sharingError && !isSharingOpen && (
          <p className="map-sharing-error" role="alert">{sharingError}</p>
        )}
        <p
          className={`map-find-status${mapSearchFeedback?.transient
            ? ' map-find-status--transient'
            : ''}`}
          role="status"
          aria-live="polite"
        >
          {mapSearchFeedback?.message || locationNotice ||
            (query && creators.length > 0 && visibleUsers.length === 0
              ? 'No nearby profiles match that search.'
              : '')}
        </p>
        {mapSearchFeedback?.retryable && (
          <button
            className="map-search-retry map-search-feedback--transient"
            onClick={findNearbyCreators}
            type="button"
          >Retry</button>
        )}
      </section>

      <button
        className="map-find-button"
        type="button"
        onClick={findNearbyCreators}
        disabled={isSearching}
        aria-busy={isSearching}
        aria-label={isSearching
          ? 'Searching for nearby people'
          : radarFeedback?.status === 'no-results'
            ? 'Find nearby people again'
            : 'Find nearby people'}
        ref={findButtonRef}
        title="Find nearby people"
      >
        <Icon name="search" size={22} />
      </button>

      {isSharingOpen && (
        <BottomSheet
          className="map-sharing-sheet"
          eyebrow="MAP VISIBILITY"
          onClose={() => setIsSharingOpen(false)}
          title="Who can see you"
        >
          {user?.activeIdentity?.type === 'personal' && (
            <div className="map-sharing-controls">
              <SharingControl
                busy={sharingBusy}
                emailVerified={user?.emailVerified === true}
                expiresAt={user?.personalSharingExpiresAt}
                mode={user?.personalSharingMode}
                onStart={(duration) => void updatePersonalSharing('friends', duration)}
                onStop={() => void updatePersonalSharing('ghost')}
              />
            </div>
          )}
          {user?.activeIdentity?.type === 'creator' && (
            <CreatorAvailabilityControls
              available={user.creatorProfile?.available === true}
              availableUntil={user.creatorProfile?.availableUntil}
              busy={sharingBusy}
              emailVerified={user?.emailVerified === true}
              onExtend={(duration) => void updateCreatorAvailability(true, duration, true)}
              onHide={() => void makeCreatorHidden()}
              onStart={(duration) => void updateCreatorAvailability(true, duration)}
            />
          )}
          {sharingError && (
            <p className="map-sharing-error" role="alert">{sharingError}</p>
          )}
        </BottomSheet>
      )}

      {(notice || availabilityNotice) && (
        <p className="map-notice" role="status">{availabilityNotice || notice}</p>
      )}

      {selectedUser?.gone === true ? (
        <section
          aria-label="Selected person status"
          className="map-peek map-peek--gone"
          role="status"
        >
          <p className="map-peek__gone-text">{"They're no longer nearby"}</p>
          <button
            className="map-peek__close map-peek__close--label"
            onClick={() => setSelectedUser(null)}
            type="button"
          >
            Close
          </button>
        </section>
      ) : selectedUser && (
        <MapPeek
          key={selectedUser.id}
          target={selectedUser}
          onBook={() => {
            if (user?.activeIdentity?.type !== 'personal') {
              setNotice('Switch to your personal profile to book a Creator.')
              return
            }
            setBookingCreator(selectedUser)
          }}
          onClose={() => setSelectedUser(null)}
          onMessage={() => {
            if (user?.activeIdentity?.type !== 'personal') {
              setNotice('Switch to your personal profile to chat with a Student.')
              return
            }
            setChatPeer(selectedUser)
            setSelectedUser(null)
            setIsChatOpen(true)
          }}
          onReport={() => setReportingProfileId(selectedUser.id)}
          onBlock={() => {
            setBlockError('')
            setBlockTarget(selectedUser)
          }}
        />
      )}

      {isProfileOpen && (
        <ProfilePanel
          user={user}
          friendCount={friendCount}
          pendingFriendRequests={pendingFriendRequestCount}
          onCreatePost={() => setIsCreateOpen(true)}
          onIdentityChanged={handleIdentityChanged}
        />
      )}

      {isChatOpen && (
        <ChatPanel
          user={user}
          initialPeer={chatPeer}
        />
      )}

      {isFeedOpen && (
        <PostFeedPanel
          user={user}
          onCreatePost={(tab = 'photo') => setIsCreateOpen(tab)}
          onSessionRefresh={refreshSession}
          refreshTrigger={feedRefreshKey}
        />
      )}
      {isCreateOpen && (
        <CreatePostSheet
          user={user}
          initialTab={isCreateOpen === 'poll'
            ? 'poll'
            : isCreateOpen === 'event'
              ? 'event'
              : 'photo'}
          onClose={() => setIsCreateOpen(false)}
          onCreated={() => {
            setIsCreateOpen(false)
            setFeedRefreshKey((key) => key + 1)
            setIsFeedOpen(true)
          }}
        />
      )}
      {bookingCreator && (
        <BookingRequestSheet
          creator={bookingCreator}
          onClose={() => setBookingCreator(null)}
          onCreated={() => {
            setBookingCreator(null)
            setNotice('Booking request sent.')
          }}
        />
      )}
      {reportingProfileId !== null && (
        <ReportSheet
          targetType="profile"
          targetId={reportingProfileId}
          onClose={() => setReportingProfileId(null)}
        />
      )}

      {blockTarget && (
        <ModalDialog
          busy={blockBusy}
          className="block-dialog"
          labelledBy="block-dialog-title"
          onClose={() => {
            if (!blockBusy) {
              setBlockTarget(null)
              setBlockError('')
            }
          }}
        >
          <h2 className="modal-dialog__title" id="block-dialog-title">
            Block {blockTarget.businessName || blockTarget.name}?
          </h2>
          <div className="modal-dialog__body">
            <p>
              You will disappear from each other&apos;s radar and chats right
              away, and any location sharing between you ends.
            </p>
            {blockError && (
              <p className="block-dialog__error" role="alert">{blockError}</p>
            )}
          </div>
          <div className="modal-dialog__actions">
            <button
              className="modal-dialog__button"
              disabled={blockBusy}
              onClick={() => {
                setBlockTarget(null)
                setBlockError('')
              }}
              type="button"
            >
              Cancel
            </button>
            <button
              aria-busy={blockBusy}
              className="modal-dialog__button modal-dialog__button--primary block-dialog__confirm"
              disabled={blockBusy}
              onClick={() => void confirmBlockTarget()}
              type="button"
            >
              {blockBusy ? 'Blocking…' : 'Block'}
            </button>
          </div>
        </ModalDialog>
      )}

      <nav className="map-navigation" ref={navigationRef} aria-label="Main navigation">
        {navigation.map((item) => {
          const isCreateButton = item.label === 'Create post'
          const isMapActive = !isProfileOpen && !isChatOpen && !isFeedOpen &&
            !isCreateOpen && !bookingCreator
          const isActive = (item.label === 'Map' && isMapActive) ||
            (item.label === 'Profile' && isProfileOpen) ||
            (item.label === 'Chat' && isChatOpen) ||
            (item.label === 'Discover' && isFeedOpen)
          const showFriendBadge = item.label === 'Profile' &&
            pendingFriendRequestCount > 0
          return (
            <button
              aria-current={isActive ? 'page' : undefined}
              aria-label={showFriendBadge
                ? `Profile, ${pendingFriendRequestCount} pending friend request${pendingFriendRequestCount === 1 ? '' : 's'}`
                : item.label}
              aria-pressed={isCreateButton ? undefined : isActive}
              className={`map-navigation__button${isCreateButton
                ? ' map-navigation__button--create'
                : ''}${isActive ? ' is-active' : ''}`}
              key={item.label}
              onClick={() => handleNavigation(item.label)}
              ref={isCreateButton ? createButtonRef : undefined}
              title={item.label}
              type="button"
            >
              <Icon name={item.icon} size={isCreateButton ? 22 : 20} />
              {showFriendBadge && (
                <span aria-hidden="true" className="map-navigation__badge">
                  {pendingFriendRequestCount > 99 ? '99+' : pendingFriendRequestCount}
                </span>
              )}
              {!isCreateButton && (
                <span className="map-navigation__label">
                  {item.label}
                </span>
              )}
            </button>
          )
        })}
      </nav>
    </main>
  )
}
