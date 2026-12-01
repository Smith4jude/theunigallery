import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { divIcon } from 'leaflet'
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet'

const DEFAULT_LOCATION = { lat: 5.5906, lng: -0.1821 }
const TODAY_UTC = new Date().toISOString().slice(0, 10)
const photographerIcon = divIcon({
  className: '',
  html: '<div class="client-map-marker"><span>📷</span></div>',
  iconSize: [38, 38],
  iconAnchor: [19, 38],
})

async function readJson(response, fallbackMessage) {
  const data = await response.json()
  if (!response.ok) {
    throw new Error(data.error || fallbackMessage)
  }
  return data
}

async function fetchConversations() {
  const response = await fetch('/messages')
  const data = await readJson(response, 'Could not load your conversations.')
  if (!Array.isArray(data.conversations)) {
    throw new Error('The conversations response was invalid.')
  }
  return data.conversations
}

async function fetchConversationMessages(photographerId) {
  const response = await fetch(`/messages?theirId=${encodeURIComponent(photographerId)}`)
  const data = await readJson(response, 'Could not load this conversation.')
  if (!Array.isArray(data.messages)) {
    throw new Error('The conversation messages response was invalid.')
  }
  return data.messages
}

async function fetchGalleryPhotos() {
  const response = await fetch('/photos')
  const data = await readJson(response, 'Could not load your gallery.')
  if (!Array.isArray(data.photos)) {
    throw new Error('The gallery response was invalid.')
  }
  return data.photos
}

async function fetchAiMatches() {
  const response = await fetch('/ai-matches')
  const data = await readJson(response, 'Could not load visual matches.')
  if (!Array.isArray(data.matches)) {
    throw new Error('The visual matches response was invalid.')
  }
  return data.matches
}

async function compressReferenceImage(file) {
  let drawable
  let objectUrl
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        drawable = await createImageBitmap(file)
      } catch {
        drawable = null
      }
    }

    if (!drawable) {
      const image = new Image()
      objectUrl = URL.createObjectURL(file)
      drawable = await new Promise((resolve, reject) => {
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('Could not read the selected image.'))
        image.src = objectUrl
      })
    }

    const width = drawable instanceof HTMLImageElement ? drawable.naturalWidth : drawable.width
    const height = drawable instanceof HTMLImageElement ? drawable.naturalHeight : drawable.height
    if (!width || !height) throw new Error('Could not read the image dimensions.')
    const scale = Math.min(1, 512 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser cannot prepare the reference image.')
    context.drawImage(drawable, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.82)
  } finally {
    if (drawable && typeof drawable.close === 'function') drawable.close()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}

function getUploadedPhotoFileName(imageUrl) {
  const match = typeof imageUrl === 'string'
    ? imageUrl.match(/^\/uploads\/(photo_[0-9]+\.jpg)$/)
    : null
  return match ? match[1] : null
}

function getInitial(name) {
  return (String(name || 'P').trim().charAt(0) || 'P').toUpperCase()
}

function formatMessageTime(timestamp, includeDate = false) {
  const date = new Date(Number(timestamp))
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, includeDate
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { hour: 'numeric', minute: '2-digit' }).format(date)
}

function formatConversationTime(timestamp) {
  const date = new Date(Number(timestamp))
  if (!Number.isFinite(date.getTime())) return ''
  const today = new Date()
  const sameDay = date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  return new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric' }).format(date)
}

function distanceBetween(origin, point) {
  const radians = (degrees) => degrees * Math.PI / 180
  const latitudeDelta = radians(point.lat - origin.lat)
  const longitudeDelta = radians(point.lng - origin.lng)
  const latitude1 = radians(origin.lat)
  const latitude2 = radians(point.lat)
  const value = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
}

function formatDistance(meters) {
  if (meters < 100) return '📍 Right next to you'
  if (meters < 500) return '📍 Nearby'
  return meters < 1000 ? `${Math.round(meters)} m away` : `${(meters / 1000).toFixed(1)} km away`
}

function MapViewport({ center }) {
  const map = useMap()

  useEffect(() => {
    map.setView([center.lat, center.lng], map.getZoom())
  }, [center, map])

  return null
}

function MapClickHandler({ onChooseLocation }) {
  useMapEvents({
    click(event) {
      onChooseLocation({ lat: event.latlng.lat, lng: event.latlng.lng })
    },
  })

  return null
}

function ClientDashboard() {
  const [user, setUser] = useState(null)
  const [photographers, setPhotographers] = useState([])
  const [location, setLocation] = useState(DEFAULT_LOCATION)
  const [searchText, setSearchText] = useState('')
  const [activeScreen, setActiveScreen] = useState('home')
  const [isLoading, setIsLoading] = useState(true)
  const [isSearching, setIsSearching] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState('')
  const [selectedContact, setSelectedContact] = useState(null)
  const [messageText, setMessageText] = useState('')
  const [isSendingMessage, setIsSendingMessage] = useState(false)
  const [conversations, setConversations] = useState([])
  const [conversationFilter, setConversationFilter] = useState('')
  const [isInboxLoading, setIsInboxLoading] = useState(false)
  const [inboxError, setInboxError] = useState('')
  const [photos, setPhotos] = useState([])
  const [isGalleryLoading, setIsGalleryLoading] = useState(false)
  const [galleryError, setGalleryError] = useState('')
  const [galleryMatchFilter, setGalleryMatchFilter] = useState(null)
  const [galleryMatchStatus, setGalleryMatchStatus] = useState('')
  const [unlockingPhotoUrls, setUnlockingPhotoUrls] = useState(() => new Set())
  const [hasReferenceImage, setHasReferenceImage] = useState(false)
  const [referenceImageFile, setReferenceImageFile] = useState(null)
  const [referenceImageConsent, setReferenceImageConsent] = useState(false)
  const [referenceImageStatus, setReferenceImageStatus] = useState('')
  const [isSavingReferenceImage, setIsSavingReferenceImage] = useState(false)
  const [isRemovingReferenceImage, setIsRemovingReferenceImage] = useState(false)
  const [aiMatches, setAiMatches] = useState([])
  const [isAiMatchesLoading, setIsAiMatchesLoading] = useState(false)
  const [aiMatchesError, setAiMatchesError] = useState('')
  const [visualSearchPhotographer, setVisualSearchPhotographer] = useState(null)
  const [visualSearchConsent, setVisualSearchConsent] = useState(false)
  const [isMatchingPhotos, setIsMatchingPhotos] = useState(false)
  const [visualSearchError, setVisualSearchError] = useState('')
  const [threadMessages, setThreadMessages] = useState([])
  const [isThreadLoading, setIsThreadLoading] = useState(false)
  const [threadError, setThreadError] = useState('')
  const [messageSent, setMessageSent] = useState('')
  const [profile, setProfile] = useState(null)
  const [isProfileOpen, setIsProfileOpen] = useState(false)
  const [isProfileLoading, setIsProfileLoading] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [bookingPhotographer, setBookingPhotographer] = useState(null)
  const [bookingError, setBookingError] = useState('')
  const [isBooking, setIsBooking] = useState(false)
  const [actionError, setActionError] = useState('')
  const searchInputRef = useRef(null)
  const referenceImageInputRef = useRef(null)
  const visualSearchInputRef = useRef(null)
  const messageListRef = useRef(null)
  const threadRequestIdRef = useRef(0)

  const loadPhotographers = useCallback(async () => {
    const response = await fetch('/active-photographers')
    const data = await readJson(response, 'Could not load active photographers.')
    if (!Array.isArray(data)) {
      throw new Error('The active photographers response was invalid.')
    }
    setPhotographers(data)
    return data
  }, [])

  useEffect(() => {
    let active = true

    async function initialize() {
      try {
        const response = await fetch('/api/me')
        const data = await readJson(response, 'Could not verify your account.')
        if (!data.authenticated || !data.user || data.user.role !== 'client') {
          window.location.assign('/login')
          return
        }
        if (!active) return
        setUser(data.user)
        const hasSavedReference = data.user.hasReferenceImage === true || data.user.hasFaceId === true
        setHasReferenceImage(hasSavedReference)
        setReferenceImageStatus(hasSavedReference
          ? 'A reference image is saved for automatic matching.'
          : 'No reference image saved yet.')
        const loadedPhotographers = await loadPhotographers()
        if (active) {
          setStatus(loadedPhotographers.length
            ? `${loadedPhotographers.length} photographer${loadedPhotographers.length === 1 ? '' : 's'} online.`
            : 'No photographers are sharing their location right now.')
        }
      } catch (error) {
        if (active) setLoadError(error.message)
      } finally {
        if (active) setIsLoading(false)
      }
    }

    document.title = 'GPC — Client'
    initialize()
    return () => { active = false }
  }, [loadPhotographers])

  useEffect(() => {
    if (activeScreen === 'search') searchInputRef.current?.focus()
  }, [activeScreen])

  useEffect(() => {
    const messageList = messageListRef.current
    if (messageList) messageList.scrollTop = messageList.scrollHeight
  }, [threadMessages, selectedContact])

  const visibleConversations = useMemo(() => {
    const items = [...conversations]
    if (selectedContact && !items.some((item) =>
      Number(item.photographerId) === Number(selectedContact.id))) {
      items.unshift({
        photographerId: selectedContact.id,
        photographerName: selectedContact.spot || 'Photographer',
        lastMessage: null,
      })
    }
    const query = conversationFilter.trim().toLocaleLowerCase()
    return items.filter((item) =>
      String(item.photographerName || '').toLocaleLowerCase().includes(query))
  }, [conversationFilter, conversations, selectedContact])

  const visiblePhotographers = useMemo(() => {
    const query = searchText.trim().toLocaleLowerCase()
    return photographers
      .filter((photographer) => !query ||
        String(photographer.spot || '').toLocaleLowerCase().includes(query))
      .map((photographer) => ({
        ...photographer,
        distance: Number.isFinite(Number(photographer.lat)) &&
          Number.isFinite(Number(photographer.lng))
          ? distanceBetween(location, { lat: Number(photographer.lat), lng: Number(photographer.lng) })
          : null,
      }))
      .sort((first, second) => (first.distance ?? Infinity) - (second.distance ?? Infinity))
  }, [location, photographers, searchText])

  const visibleGalleryPhotos = useMemo(() => {
    if (!galleryMatchFilter) return photos
    const matchedFileNames = new Set(galleryMatchFilter.fileNames)
    return photos.filter((photo) =>
      Number(photo.photographerId) === galleryMatchFilter.photographerId &&
      matchedFileNames.has(photo.fileName))
  }, [galleryMatchFilter, photos])

  const galleryPhotoGroups = useMemo(() => {
    const groups = new Map()
    visibleGalleryPhotos.forEach((photo) => {
      const photographerId = Number(photo.photographerId)
      if (!Number.isSafeInteger(photographerId) || photographerId <= 0) return
      if (!groups.has(photographerId)) {
        groups.set(photographerId, {
          photographerId,
          spot: photo.spot || 'Photographer',
          allowGeminiPhotoMatching: photo.allowGeminiPhotoMatching === true,
          photos: [],
        })
      }
      groups.get(photographerId).photos.push(photo)
    })
    return Array.from(groups.values()).map((group) => ({
      ...group,
      photos: group.photos.slice().sort((first, second) => Number(second.time) - Number(first.time)),
    }))
  }, [visibleGalleryPhotos])

  async function searchNearby() {
    setIsSearching(true)
    setLoadError('')
    try {
      const loaded = await loadPhotographers()
      setStatus(loaded.length
        ? `Found ${loaded.length} active photographer${loaded.length === 1 ? '' : 's'}.`
        : 'No photographers are sharing their location right now.')
    } catch (error) {
      setLoadError(error.message)
    } finally {
      setIsSearching(false)
    }
  }

  function findNearMe() {
    setStatus('')
    if (!navigator.geolocation) {
      setStatus('Location is not available in this browser.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocation({ lat: coords.latitude, lng: coords.longitude })
        setStatus('Map centered on your location. Choose Find Photographers to refresh results.')
      },
      (error) => setStatus(error.message || 'Could not access your location.'),
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  async function logOut() {
    setActionError('')
    try {
      const response = await fetch('/logout', { method: 'POST' })
      await readJson(response, 'Could not log out.')
      window.location.assign('/login')
    } catch (error) {
      setActionError(error.message)
    }
  }

  async function refreshInbox() {
    setIsInboxLoading(true)
    setInboxError('')
    try {
      setConversations(await fetchConversations())
    } catch (error) {
      setInboxError(error.message)
    } finally {
      setIsInboxLoading(false)
    }
  }

  async function refreshGallery() {
    setIsGalleryLoading(true)
    setGalleryError('')
    setGalleryMatchFilter(null)
    setGalleryMatchStatus('')
    try {
      setPhotos(await fetchGalleryPhotos())
    } catch (error) {
      setGalleryError(error.message)
    } finally {
      setIsGalleryLoading(false)
    }
  }

  async function loadConversation(contact) {
    const requestId = ++threadRequestIdRef.current
    setIsThreadLoading(true)
    setThreadError('')
    setMessageSent('')
    try {
      const items = await fetchConversationMessages(contact.id)
      if (requestId === threadRequestIdRef.current) setThreadMessages(items)
    } catch (error) {
      if (requestId === threadRequestIdRef.current) setThreadError(error.message)
    } finally {
      if (requestId === threadRequestIdRef.current) setIsThreadLoading(false)
    }
  }

  function openConversation(contact) {
    setSelectedContact(contact)
    setThreadMessages([])
    void loadConversation(contact)
  }

  function startConversation(contact) {
    openConversation(contact)
    setActiveScreen('inbox')
    void refreshInbox()
  }

  function navigateToScreen(screen) {
    setActiveScreen(screen)
    if (screen === 'gallery') {
      void refreshGallery()
    } else if (screen === 'inbox') {
      void refreshInbox()
      if (selectedContact) void loadConversation(selectedContact)
    } else if (screen === 'profile') {
      void refreshAiMatches()
    }
  }

  function closeConversation() {
    threadRequestIdRef.current += 1
    setSelectedContact(null)
    setThreadMessages([])
  }

  async function openProfile(photographer) {
    setProfile(null)
    setProfileError('')
    setIsProfileOpen(true)
    setIsProfileLoading(true)
    try {
      const response = await fetch(`/photographer/${encodeURIComponent(photographer.id)}/profile`)
      const data = await readJson(response, 'Could not load this photographer profile.')
      setProfile(data.photographer)
    } catch (error) {
      setProfileError(error.message)
    } finally {
      setIsProfileLoading(false)
    }
  }

  async function saveReferenceImage() {
    if (!referenceImageFile) {
      setReferenceImageStatus('Choose an image before saving.')
      return
    }
    if (!referenceImageConsent) {
      setReferenceImageStatus('Consent is required before saving your reference image.')
      return
    }

    setIsSavingReferenceImage(true)
    setReferenceImageStatus('')
    try {
      const referenceImage = await compressReferenceImage(referenceImageFile)
      const response = await fetch('/save-face', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ referenceImage, consent: true }),
      })
      const data = await readJson(response, 'Could not save your reference image.')
      if (data.ok !== true || (data.hasReferenceImage !== true && data.hasFaceId !== true)) {
        throw new Error('The server did not confirm the saved reference image.')
      }
      setHasReferenceImage(true)
      setReferenceImageFile(null)
      setReferenceImageConsent(false)
      if (referenceImageInputRef.current) referenceImageInputRef.current.value = ''
      setReferenceImageStatus('Reference image saved. New uploads can be checked when a photographer enables Gemini matching.')
      void refreshAiMatches()
    } catch (error) {
      setReferenceImageStatus(`Reference image error: ${error.message}`)
    } finally {
      setIsSavingReferenceImage(false)
    }
  }

  async function removeReferenceImage() {
    setIsRemovingReferenceImage(true)
    setReferenceImageStatus('')
    try {
      const response = await fetch('/remove-face', { method: 'POST' })
      const data = await readJson(response, 'Could not remove your reference image.')
      if (data.ok !== true || data.hasReferenceImage !== false) {
        throw new Error('The server did not confirm removal of your reference image.')
      }
      setHasReferenceImage(false)
      setReferenceImageFile(null)
      setReferenceImageConsent(false)
      if (referenceImageInputRef.current) referenceImageInputRef.current.value = ''
      setReferenceImageStatus('Saved reference image removed.')
    } catch (error) {
      setReferenceImageStatus(`Reference image error: ${error.message}`)
    } finally {
      setIsRemovingReferenceImage(false)
    }
  }

  async function refreshAiMatches() {
    setIsAiMatchesLoading(true)
    setAiMatchesError('')
    try {
      setAiMatches(await fetchAiMatches())
    } catch (error) {
      setAiMatchesError(error.message)
    } finally {
      setIsAiMatchesLoading(false)
    }
  }

  async function ensureClientDevice() {
    const response = await fetch('/device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        spot: user?.spot || user?.username || 'Client',
        phone: user?.phone || '',
        online: false,
      }),
    })
    const data = await readJson(response, 'Could not save your client profile.')
    if (data.ok !== true) throw new Error('The server did not confirm your client profile.')
  }

  function openVisualSearch(group) {
    setVisualSearchPhotographer({ id: group.photographerId, spot: group.spot })
    setVisualSearchConsent(false)
    setVisualSearchError('')
    if (visualSearchInputRef.current) visualSearchInputRef.current.value = ''
  }

  async function findMatchingPhotos(referenceFile, useSavedReference = false) {
    if (!visualSearchPhotographer) return
    if (!visualSearchConsent) {
      setVisualSearchError('Consent is required before searching photos.')
      return
    }
    if (useSavedReference && !hasReferenceImage) {
      setVisualSearchError('Save a reference image in your Profile first.')
      return
    }
    if (!useSavedReference && !referenceFile) {
      setVisualSearchError('Choose an image for this search.')
      return
    }

    setIsMatchingPhotos(true)
    setVisualSearchError('')
    try {
      await ensureClientDevice()
      const body = {
        photographerId: visualSearchPhotographer.id,
        consent: true,
      }
      if (useSavedReference) {
        body.useSavedReference = true
      } else {
        body.referenceImage = await compressReferenceImage(referenceFile)
      }
      const response = await fetch('/match-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await readJson(response, 'Photo matching failed.')
      if (data.ok !== true || !Array.isArray(data.matches)) {
        throw new Error('The server returned an invalid photo-match response.')
      }
      const matches = data.matches.filter((fileName) =>
        typeof fileName === 'string' && /^photo_[0-9]+\.jpg$/.test(fileName))
      setGalleryMatchFilter({
        photographerId: visualSearchPhotographer.id,
        fileNames: matches,
      })
      setGalleryMatchStatus(matches.length
        ? `Showing ${matches.length} possible match${matches.length === 1 ? '' : 'es'}. Gemini can make mistakes.`
        : 'No likely matches found in this photographer’s gallery.')
      if (Number(data.scannedCount) > 0) {
        setGalleryMatchStatus((current) => `${current} (${data.scannedCount} gallery photos scanned.)`)
      }
      setVisualSearchPhotographer(null)
      setVisualSearchConsent(false)
    } catch (error) {
      setVisualSearchError(error.message)
    } finally {
      setIsMatchingPhotos(false)
    }
  }

  function handleVisualSearchFileChange(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) void findMatchingPhotos(file)
  }

  async function sendMessage(event) {
    event.preventDefault()
    if (!selectedContact || !messageText.trim()) return
    setIsSendingMessage(true)
    setThreadError('')
    setMessageSent('')
    try {
      const response = await fetch('/send-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toId: selectedContact.id, text: messageText.trim() }),
      })
      const data = await readJson(response, 'Could not send your message.')
      if (!data.message) throw new Error('The server did not confirm the sent message.')
      setThreadMessages((current) => [...current, data.message])
      setMessageText('')
      setMessageSent('Message sent')
      try {
        setConversations(await fetchConversations())
      } catch (error) {
        setInboxError(error.message)
      }
    } catch (error) {
      setThreadError(error.message)
    } finally {
      setIsSendingMessage(false)
    }
  }

  function setPhotoUnlocking(imageUrl, isUnlocking) {
    setUnlockingPhotoUrls((current) => {
      const next = new Set(current)
      if (isUnlocking) next.add(imageUrl)
      else next.delete(imageUrl)
      return next
    })
  }

  async function unlockPhoto(imageUrl, setError, refreshUnlockedItems) {
    setError('')
    setPhotoUnlocking(imageUrl, true)
    try {
      const response = await fetch('/unlock-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl }),
      })
      const data = await readJson(response, 'Could not unlock this photo.')
      if (data.ok !== true || data.locked !== false ||
          typeof data.fileName !== 'string' || typeof data.imageUrl !== 'string') {
        throw new Error('The server did not confirm the photo unlock.')
      }
      const unlockedAt = 'clear'
      setPhotos((current) => current.map((photo) => photo.fileName === data.fileName
        ? { ...photo, locked: false, unlockedAt }
        : photo))
      setThreadMessages((current) => current.map((message) =>
        message.imageUrl === imageUrl || message.imageUrl === data.imageUrl
        ? { ...message, locked: false, unlockedAt }
        : message))
      setAiMatches((current) => current.map((match) =>
        match.imageUrl === imageUrl || match.imageUrl === data.imageUrl
        ? { ...match, locked: false, unlockedAt }
        : match))
      await refreshUnlockedItems(data, unlockedAt)
    } catch (error) {
      setError(error.message)
    } finally {
      setPhotoUnlocking(imageUrl, false)
    }
  }

  function unlockMessagePhoto(imageUrl) {
    void unlockPhoto(imageUrl, setThreadError, async (data, unlockedAt) => {
      if (!selectedContact) return
      const messages = await fetchConversationMessages(selectedContact.id)
      setThreadMessages(messages.map((message) =>
        message.imageUrl === data.imageUrl && message.locked !== true
          ? { ...message, unlockedAt }
          : message))
    })
  }

  function unlockGalleryPhoto(photo) {
    void unlockPhoto(
      `/uploads/${encodeURIComponent(photo.fileName)}`,
      setGalleryError,
      async (data, unlockedAt) => {
        const updatedPhotos = await fetchGalleryPhotos()
        setPhotos(updatedPhotos.map((item) =>
          item.fileName === data.fileName && item.locked !== true
            ? { ...item, unlockedAt }
            : item))
      }
    )
  }

  function unlockAiMatch(match) {
    void unlockPhoto(match.imageUrl, setAiMatchesError, async (data, unlockedAt) => {
      const matches = await fetchAiMatches()
      setAiMatches(matches.map((item) =>
        item.imageUrl === data.imageUrl && item.locked !== true
          ? { ...item, unlockedAt }
          : item))
    })
  }

  async function submitBooking(event) {
    event.preventDefault()
    if (!bookingPhotographer) return
    setBookingError('')
    setIsBooking(true)
    const formData = new FormData(event.currentTarget)
    try {
      const response = await fetch('/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          photographerId: bookingPhotographer.id,
          date: formData.get('date'),
          time: formData.get('time'),
          details: String(formData.get('details') || '').trim(),
        }),
      })
      await readJson(response, 'Could not send your booking request.')
      setBookingPhotographer(null)
      setStatus('Booking request sent.')
    } catch (error) {
      setBookingError(error.message)
    } finally {
      setIsBooking(false)
    }
  }

  const listSection = (
    <div id="results-container" className="client-results-container" aria-label="Photographer search results">
      <div className="client-results-container__head">
        <div>
          <p className="eyebrow">DISCOVER NEARBY</p>
          <h2>Photographers</h2>
        </div>
        <p className="client-results-container__hint">Sorted by distance</p>
      </div>
      <label className="field client-search-field">
        <span className="sr-only">Search photographers</span>
        <input
          ref={searchInputRef}
          className="input"
          type="search"
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          placeholder="Search photographers…"
          aria-label="Search photographers"
        />
      </label>
      {loadError && <p className="status-text client-list-error" role="alert">{loadError}</p>}
      {status && <p className="status-text" role="status" aria-live="polite">{status}</p>}
      {isLoading ? (
        <div className="empty" role="status">Loading photographers…</div>
      ) : visiblePhotographers.length ? (
        <section className="photographer-list" aria-live="polite" aria-label="Photographers">
          {visiblePhotographers.map((photographer) => (
            <article className="card result photographer-card fade-in-up" key={photographer.id}>
              <div className="result__top">
                <div className="photographer-card__avatar" aria-hidden="true">
                  <span className="photographer-card__avatar-fallback">📷</span>
                </div>
                <div className="result__body">
                  <div className="photographer-card__heading">
                    <h2 className="result__name">{photographer.spot || 'Photographer'}</h2>
                    <span className="photographer-card__rate">Live</span>
                  </div>
                  <div className="result__meta">
                    <span className="distance">
                      {photographer.distance === null ? 'Location unavailable' : formatDistance(photographer.distance)}
                    </span>
                    <span className="pill">● Online</span>
                  </div>
                </div>
              </div>
              <div className="btn-row photographer-card__actions">
                <button className="btn btn--ghost" type="button" onClick={() => openProfile(photographer)}>
                  Profile
                </button>
                <button
                  className="btn btn--ghost"
                  type="button"
                  disabled={!photographer.acceptBookings}
                  onClick={() => {
                    setBookingError('')
                    setBookingPhotographer(photographer)
                  }}
                  title={photographer.acceptBookings ? 'Book this photographer' : 'Not accepting bookings'}
                >
                  Book
                </button>
                <button
                  className="btn btn--primary photographer-card__message"
                  type="button"
                  onClick={() => {
                    setActionError('')
                    startConversation(photographer)
                  }}
                >
                  Message
                </button>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <div className="empty">
          <span className="empty__title">{searchText ? 'No matching photographers' : 'No photographers online'}</span>
          <span className="empty__body">
            {searchText ? 'Try another name or team.' : 'Use Find Photographers to refresh live locations.'}
          </span>
        </div>
      )}
    </div>
  )

  return (
    <main className={`app client-app${activeScreen === 'inbox' ? ' client-app--wide' : ''}`}>
      <header className="app-header client-app-header">
        <a className="brand" href="/" aria-label="GPC home">
          <span className="brand__mark" aria-hidden="true">📍</span>
          <span className="brand__text">
            <span className="brand__name">GPC Client</span>
            <span className="brand__sub">Campus Photographer Network</span>
          </span>
        </a>
        <div className="client-app-header__actions">
          <span className="client-live-pill"><span aria-hidden="true" />Live</span>
          <div className="auth-bar">
            <span className="auth-bar__identity">{user?.spot || user?.username || ''}</span>
            <button className="auth-bar__logout" type="button" onClick={logOut}>Log out</button>
          </div>
        </div>
      </header>

      {activeScreen === 'home' && (
        <section className="client-screen client-screen--home" aria-labelledby="clientHomeTitle">
          <div className="page-head client-screen__sr-heading">
            <p className="eyebrow">DISCOVER NEARBY</p>
            <h1 id="clientHomeTitle">Find a Photographer</h1>
            <p className="page-head__lead">See campus photographers around you and follow their live location.</p>
          </div>
          <section className="client-map-stage" aria-label="Photographer map">
            <MapContainer
              className="map"
              center={[location.lat, location.lng]}
              zoom={14}
              scrollWheelZoom
              aria-label="Map showing active photographers"
            >
              <MapViewport center={location} />
              <MapClickHandler onChooseLocation={(point) => {
                setLocation(point)
                setStatus('Search area updated. Choose Find Photographers to refresh results.')
              }} />
              <TileLayer
                attribution="&copy; OpenStreetMap contributors"
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              {photographers.map((photographer) => (
                Number.isFinite(Number(photographer.lat)) && Number.isFinite(Number(photographer.lng)) && (
                  <Marker
                    key={photographer.id}
                    position={[Number(photographer.lat), Number(photographer.lng)]}
                    icon={photographerIcon}
                    title={photographer.spot || 'Photographer'}
                  />
                )
              ))}
            </MapContainer>
            <div className="client-map__location" aria-label="Selected search area">
              <span aria-hidden="true">📍</span>
              <span>{location.lat.toFixed(4)}, {location.lng.toFixed(4)}</span>
            </div>
            <div className="client-map__tools">
              <button className="map-tool" type="button" onClick={findNearMe} aria-label="Find photographers near me">
                <span aria-hidden="true">⌖</span><span>Near me</span>
              </button>
            </div>
            <button
              className="btn btn--primary map-search-button"
              type="button"
              onClick={searchNearby}
              disabled={isSearching}
              aria-busy={isSearching}
            >
              {isSearching ? 'Finding photographers…' : 'Find Photographers Around'}
            </button>
          </section>
          {listSection}
        </section>
      )}

      {activeScreen === 'search' && (
        <section className="client-screen client-screen--search" aria-labelledby="clientSearchTitle">
          <div className="page-head">
            <p className="eyebrow">DISCOVER NEARBY</p>
            <h1 id="clientSearchTitle">Search photographers</h1>
            <p className="page-head__lead">Search live photographers by name or team.</p>
          </div>
          {listSection}
        </section>
      )}

      {activeScreen === 'gallery' && (
        <section className="client-screen client-screen--gallery" aria-labelledby="clientGalleryTitle">
          <div className="client-gallery__head">
            <div className="page-head">
              <p className="eyebrow">YOUR PHOTOS</p>
              <h1 id="clientGalleryTitle">Gallery</h1>
              <p className="page-head__lead">Unlock photographer photos to view and download them.</p>
            </div>
            <button
              className="client-inbox-refresh"
              type="button"
              onClick={refreshGallery}
              disabled={isGalleryLoading}
              aria-label="Refresh gallery"
              title="Refresh gallery"
            >
              {isGalleryLoading ? '…' : '↻'}
            </button>
          </div>
          {galleryError && <p className="client-list-error" role="alert">{galleryError}</p>}
          {galleryMatchFilter && (
            <div className="client-gallery__match-status" role="status">
              <span>{galleryMatchStatus}</span>
              <button
                className="btn btn--ghost"
                type="button"
                onClick={() => {
                  setGalleryMatchFilter(null)
                  setGalleryMatchStatus('')
                }}
              >
                Show all photos
              </button>
            </div>
          )}
          {isGalleryLoading && photos.length === 0 ? (
            <p className="client-inbox-note" role="status">Loading your gallery…</p>
          ) : galleryPhotoGroups.length ? (
            <div className="client-gallery__groups" aria-live="polite">
              {galleryPhotoGroups.map((group) => (
                <section className="client-gallery-group" key={group.photographerId}>
                  <header className="client-gallery-group__head">
                    <div>
                      <h2>{group.spot}</h2>
                      <span>{group.photos.length} {group.photos.length === 1 ? 'photo' : 'photos'}</span>
                    </div>
                    {!group.allowGeminiPhotoMatching && (
                      <p className="client-gallery-search-note">
                        Gemini matching is not enabled for this photographer.
                      </p>
                    )}
                    <button
                      className="btn btn--ghost client-gallery-search-button"
                      type="button"
                      onClick={() => openVisualSearch(group)}
                      disabled={!group.allowGeminiPhotoMatching || isMatchingPhotos}
                      title={group.allowGeminiPhotoMatching
                        ? 'Search this photographer’s gallery with Gemini'
                        : 'This photographer has not enabled Gemini matching'}
                    >
                      🔎 Find My Photos
                    </button>
                  </header>
                  <div className="client-gallery__grid">
                    {group.photos.map((photo) => {
                      const imageUrl = `/uploads/${encodeURIComponent(photo.fileName)}`
                      const isLocked = photo.locked === true
                      const imageSource = photo.unlockedAt
                        ? `${imageUrl}?unlocked=${photo.unlockedAt}`
                        : imageUrl

                      return (
                        <article className="client-gallery-photo" key={photo.fileName}>
                          <div className="client-gallery-photo__image-wrap">
                            <img
                              className={`gallery-photo__image${isLocked ? ' gallery-photo__image--locked' : ''}`}
                              src={imageSource}
                              alt={isLocked ? 'Locked photo preview' : `Photo from ${group.spot}`}
                              loading="lazy"
                              draggable={!isLocked}
                              onContextMenu={isLocked ? (event) => event.preventDefault() : undefined}
                              onDragStart={isLocked ? (event) => event.preventDefault() : undefined}
                            />
                            {isLocked && (
                              <div
                                className="watermark-overlay"
                                onContextMenu={(event) => event.preventDefault()}
                              >
                                <button
                                  className="btn btn--primary client-gallery-photo__action"
                                  type="button"
                                  onClick={() => unlockGalleryPhoto(photo)}
                                  disabled={unlockingPhotoUrls.has(imageUrl)}
                                >
                                  {unlockingPhotoUrls.has(imageUrl) ? 'Unlocking…' : '🔒 Unlock (10 GHS)'}
                                </button>
                              </div>
                            )}
                          </div>
                          <div className="client-gallery-photo__details">
                            {!isLocked && (
                              <a
                                className="btn btn--primary client-gallery-photo__action"
                                href={imageSource}
                                download={photo.fileName}
                              >
                                ⬇️ Download
                              </a>
                            )}
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : !isGalleryLoading && !galleryError ? (
            <div className="empty">
              <span className="empty__title">
                {galleryMatchFilter ? 'No matching photos found' : 'Your gallery is empty'}
              </span>
              <span className="empty__body">
                {galleryMatchFilter
                  ? 'Try another photo or show all photos.'
                  : 'Photos shared by photographers will appear here.'}
              </span>
            </div>
          ) : null}
          <input
            ref={visualSearchInputRef}
            className="client-visual-search__file-input"
            type="file"
            accept="image/*"
            onChange={handleVisualSearchFileChange}
            tabIndex="-1"
            aria-hidden="true"
            hidden
          />
        </section>
      )}

      {activeScreen === 'inbox' && (
        <section className="client-screen client-screen--inbox" aria-labelledby="clientInboxTitle">
          <div className="page-head">
            <p className="eyebrow">YOUR CONVERSATIONS</p>
            <div className="client-inbox__title-row">
              <h1 id="clientInboxTitle">Inbox</h1>
              <span>
                {visibleConversations.length} {visibleConversations.length === 1 ? 'conversation' : 'conversations'}
              </span>
            </div>
          </div>
          <div className={`client-inbox-shell${selectedContact ? ' client-inbox-shell--thread' : ''}`}>
            <aside className="client-conversation-rail" aria-label="Conversations">
              <div className="client-conversation-rail__head">
                <h2>Messages</h2>
                <button
                  className="client-inbox-refresh"
                  type="button"
                  onClick={refreshInbox}
                  disabled={isInboxLoading}
                  aria-label="Refresh conversations"
                  title="Refresh conversations"
                >
                  {isInboxLoading ? '…' : '↻'}
                </button>
              </div>
              <label className="client-search-field client-conversation-search">
                <span className="sr-only">Search conversations</span>
                <input
                  className="input"
                  type="search"
                  value={conversationFilter}
                  onChange={(event) => setConversationFilter(event.target.value)}
                  placeholder="Search conversations"
                  aria-label="Search conversations"
                />
              </label>
              {inboxError && (
                <div className="client-inbox-error" role="alert">
                  <p>{inboxError}</p>
                  <button className="btn btn--ghost" type="button" onClick={refreshInbox}>Try again</button>
                </div>
              )}
              <div className="client-conversation-list" aria-live="polite">
                {isInboxLoading && conversations.length === 0 ? (
                  <p className="client-inbox-note" role="status">Loading conversations…</p>
                ) : visibleConversations.length ? visibleConversations.map((conversation) => {
                  const photographerId = Number(conversation.photographerId)
                  const name = conversation.photographerName || 'Photographer'
                  const lastMessage = conversation.lastMessage
                  const previewText = lastMessage?.imageUrl ? 'Photo' : lastMessage?.text || 'No messages yet'
                  const preview = Number(lastMessage?.fromId) === Number(user?.id)
                    ? `You: ${previewText}`
                    : previewText
                  const isSelected = Number(selectedContact?.id) === photographerId

                  return (
                    <button
                      className={`client-conversation-item${isSelected ? ' is-selected' : ''}`}
                      key={photographerId}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => openConversation({ id: photographerId, spot: name })}
                    >
                      <span className="client-conversation-avatar" aria-hidden="true">{getInitial(name)}</span>
                      <span className="client-conversation-item__copy">
                        <span className="client-conversation-item__top">
                          <span className="client-conversation-item__name">{name}</span>
                          <time>{formatConversationTime(lastMessage?.time)}</time>
                        </span>
                        <span className="client-conversation-item__preview">{preview}</span>
                      </span>
                    </button>
                  )
                }) : !inboxError && !isInboxLoading ? (
                  <div className="client-inbox-empty">
                    <span className="client-inbox-empty__mark" aria-hidden="true">✉</span>
                    <strong>{conversationFilter ? 'No matching conversations' : 'No conversations yet'}</strong>
                    <p>{conversationFilter
                      ? 'Try another photographer or team name.'
                      : 'Message a photographer to start planning your shoot.'}</p>
                    {!conversationFilter && (
                      <button className="btn btn--primary" type="button" onClick={() => setActiveScreen('search')}>
                        Find a photographer
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            </aside>

            <section className="client-conversation-panel" aria-label="Conversation">
              {selectedContact ? (
                <>
                  <header className="client-conversation__header">
                    <button
                      className="client-conversation__back"
                      type="button"
                      aria-label="Back to conversations"
                      onClick={closeConversation}
                    >
                      ‹
                    </button>
                    <span className="client-conversation-avatar client-conversation-avatar--large" aria-hidden="true">
                      {getInitial(selectedContact.spot)}
                    </span>
                    <div className="client-conversation__identity">
                      <h2>{selectedContact.spot || 'Photographer'}</h2>
                      <span>Photographer</span>
                    </div>
                    <button
                      className="client-conversation-profile"
                      type="button"
                      onClick={() => openProfile(selectedContact)}
                    >
                      View profile
                    </button>
                  </header>
                  <div className="client-chat__messages" ref={messageListRef} role="log" aria-live="polite" aria-label="Messages">
                    {isThreadLoading ? (
                      <p className="client-inbox-note" role="status">Loading messages…</p>
                    ) : threadError ? (
                      <div className="client-thread-error" role="alert">
                        <p>{threadError}</p>
                        <button className="btn btn--ghost" type="button" onClick={() => loadConversation(selectedContact)}>
                          Try again
                        </button>
                      </div>
                    ) : threadMessages.length ? threadMessages.map((message) => {
                      const isOwnMessage = Number(message.fromId) === Number(user?.id)
                      const isLocked = message.locked === true

                      return (
                        <article
                          className={`client-chat-message${isOwnMessage ? ' client-chat-message--own' : ''}`}
                          key={message.id}
                        >
                          <span className="client-chat-message__sender">
                            {isOwnMessage ? 'You' : selectedContact.spot || message.senderName || 'Photographer'}
                          </span>
                          {message.text && <p>{message.text}</p>}
                          {message.imageUrl && (
                            <div className={`client-chat-message__photo${isLocked ? ' is-locked' : ''}`}>
                              <div className="client-chat-message__image-wrap">
                                <img
                                  className={`chat-photo__image${isLocked ? ' chat-photo__image--locked' : ''}`}
                                  src={message.unlockedAt
                                    ? `${message.imageUrl}?unlocked=${message.unlockedAt}`
                                    : message.imageUrl}
                                  alt={isLocked ? 'Locked photo preview' : 'Photo shared in conversation'}
                                  loading="lazy"
                                  draggable={!isLocked}
                                  onContextMenu={isLocked ? (event) => event.preventDefault() : undefined}
                                  onDragStart={isLocked ? (event) => event.preventDefault() : undefined}
                                />
                                {isLocked && (
                                  <div
                                    className="watermark-overlay"
                                    onContextMenu={(event) => event.preventDefault()}
                                  >
                                    <button
                                      className="client-chat-message__unlock"
                                      type="button"
                                      onClick={() => unlockMessagePhoto(message.imageUrl)}
                                      disabled={unlockingPhotoUrls.has(message.imageUrl)}
                                    >
                                      {unlockingPhotoUrls.has(message.imageUrl)
                                        ? 'Unlocking…'
                                        : '🔒 Unlock (10 GHS)'}
                                    </button>
                                  </div>
                                )}
                              </div>
                              {isLocked && (
                                <span className="client-chat-message__locked-note">Unlock to download</span>
                              )}
                              {!isLocked && (
                                <a
                                  className="client-chat-message__download"
                                  href={message.unlockedAt
                                    ? `${message.imageUrl}?unlocked=${message.unlockedAt}`
                                    : message.imageUrl}
                                  download={message.imageUrl.split('/').pop() || 'photo.jpg'}
                                >
                                  ⬇️ Download
                                </a>
                              )}
                            </div>
                          )}
                          <time>{formatMessageTime(message.time)}</time>
                        </article>
                      )
                    }) : (
                      <div className="client-thread-empty">
                        <span className="client-thread-empty__mark" aria-hidden="true">✦</span>
                        <strong>This is the start of your conversation</strong>
                        <p>Ask about availability, packages, or the details of your shoot.</p>
                      </div>
                    )}
                  </div>
                  <form className="client-chat__composer" onSubmit={sendMessage}>
                    {messageSent && <p className="client-message-sent" role="status">{messageSent}</p>}
                    <div className="client-chat-composer__row">
                      <input
                        className="input"
                        type="text"
                        maxLength="1000"
                        value={messageText}
                        onChange={(event) => setMessageText(event.target.value)}
                        placeholder="Write a message…"
                        aria-label="Write a message"
                        disabled={isSendingMessage}
                      />
                      <button
                        className="btn btn--primary client-chat-send"
                        type="submit"
                        disabled={isSendingMessage || !messageText.trim()}
                      >
                        {isSendingMessage ? 'Sending…' : 'Send'}
                      </button>
                    </div>
                    <span className="client-chat-composer__hint">Enter to send · {messageText.length}/1000</span>
                  </form>
                </>
              ) : (
                <div className="client-conversation-placeholder">
                  <span className="client-conversation-placeholder__mark" aria-hidden="true">✦</span>
                  <h2>Your next great shot starts here</h2>
                  <p>Choose a photographer to pick up a conversation, or find someone new for your next event.</p>
                  <button className="btn btn--primary" type="button" onClick={() => setActiveScreen('search')}>
                    Browse photographers
                  </button>
                </div>
              )}
            </section>
          </div>
        </section>
      )}

      {activeScreen === 'profile' && (
        <section className="client-screen client-screen--profile" aria-labelledby="clientProfileTitle">
          <div className="page-head">
            <p className="eyebrow">YOUR ACCOUNT</p>
            <h1 id="clientProfileTitle">Profile</h1>
          </div>
          <section className="card">
            <div className="card__head"><h2 className="card__title">Your client account</h2></div>
            <p className="status-text"><strong>Name:</strong> {user?.spot || user?.username || 'Client'}</p>
            <p className="status-text"><strong>Username:</strong> {user?.username || ''}</p>
            {user?.phone && <p className="status-text"><strong>Phone:</strong> {user.phone}</p>}
            {actionError && <p className="status-text client-list-error" role="alert">{actionError}</p>}
            <button className="btn btn--ghost" type="button" onClick={logOut}>Log out</button>
          </section>
          <section className="card client-visual-search" aria-labelledby="visualSearchSetupTitle">
            <div className="card__head">
              <h2 className="card__title" id="visualSearchSetupTitle">Setup Visual Search</h2>
            </div>
            <p className="status-text">
              Save a selfie as your reference image. When a photographer enables Gemini matching,
              eligible new uploads can be checked for you.
            </p>
            <p className="status-text">
              A saved image is stored on the GPC server and may be sent to Google Gemini for automatic
              matching. One-time searches ask for separate consent and do not save a newly selected image.
            </p>
            {hasReferenceImage && (
              <p className="client-visual-search__saved" role="status">A reference image is saved.</p>
            )}
            <label className="field">
              <span className="field__label">Selfie or reference photo</span>
              <input
                ref={referenceImageInputRef}
                className="input"
                type="file"
                accept="image/*"
                onChange={(event) => {
                  setReferenceImageFile(event.currentTarget.files?.[0] || null)
                  setReferenceImageStatus('')
                }}
                disabled={isSavingReferenceImage || isRemovingReferenceImage}
              />
            </label>
            {referenceImageFile && (
              <p className="client-visual-search__filename">Selected: {referenceImageFile.name}</p>
            )}
            <label className="field__label reference-image-consent">
              <input
                type="checkbox"
                checked={referenceImageConsent}
                onChange={(event) => setReferenceImageConsent(event.target.checked)}
                disabled={isSavingReferenceImage || isRemovingReferenceImage}
              />
              <span>
                I consent to storing this reference image on the GPC server and using it for automatic visual matching.
              </span>
            </label>
            <div className="btn-row client-visual-search__actions">
              <button
                className="btn btn--primary"
                type="button"
                onClick={saveReferenceImage}
                disabled={!referenceImageFile || !referenceImageConsent || isSavingReferenceImage || isRemovingReferenceImage}
              >
                {isSavingReferenceImage ? 'Saving…' : hasReferenceImage ? 'Update reference image' : 'Save reference image'}
              </button>
              {hasReferenceImage && (
                <button
                  className="btn btn--ghost"
                  type="button"
                  onClick={removeReferenceImage}
                  disabled={isSavingReferenceImage || isRemovingReferenceImage}
                >
                  {isRemovingReferenceImage ? 'Removing…' : 'Remove saved image'}
                </button>
              )}
            </div>
            {referenceImageStatus && <p className="status-text" role="status" aria-live="polite">{referenceImageStatus}</p>}
          </section>
          <section className="card client-ai-matches" aria-labelledby="aiMatchesTitle">
            <div className="card__head client-ai-matches__head">
              <h2 className="card__title" id="aiMatchesTitle">🤖 Visual matches found by Gemini</h2>
              <button
                className="client-inbox-refresh"
                type="button"
                onClick={refreshAiMatches}
                disabled={isAiMatchesLoading}
                aria-label="Refresh visual matches"
                title="Refresh visual matches"
              >
                {isAiMatchesLoading ? '…' : '↻'}
              </button>
            </div>
            <p className="status-text">Gemini can make mistakes. Review each match before unlocking.</p>
            {aiMatchesError && <p className="client-list-error" role="alert">{aiMatchesError}</p>}
            {isAiMatchesLoading && aiMatches.length === 0 ? (
              <p className="client-inbox-note" role="status">Loading visual matches…</p>
            ) : aiMatches.length ? (
              <div className="client-gallery__grid">
                {aiMatches.map((match) => {
                  const fileName = getUploadedPhotoFileName(match.imageUrl)
                  if (!fileName) return null
                  const isLocked = match.locked === true
                  const imageSource = match.unlockedAt
                    ? `${match.imageUrl}?unlocked=${match.unlockedAt}`
                    : match.imageUrl

                  return (
                    <article className="client-gallery-photo" key={match.id}>
                      <div className="client-gallery-photo__image-wrap">
                        <img
                          className={`gallery-photo__image${isLocked ? ' gallery-photo__image--locked' : ''}`}
                          src={imageSource}
                          alt={isLocked ? 'Locked visual match preview' : 'Visual match found by Gemini'}
                          loading="lazy"
                          draggable={!isLocked}
                          onContextMenu={isLocked ? (event) => event.preventDefault() : undefined}
                          onDragStart={isLocked ? (event) => event.preventDefault() : undefined}
                        />
                        {isLocked && (
                          <div
                            className="watermark-overlay"
                            onContextMenu={(event) => event.preventDefault()}
                          >
                            <button
                              className="btn btn--primary client-gallery-photo__action"
                              type="button"
                              onClick={() => unlockAiMatch(match)}
                              disabled={unlockingPhotoUrls.has(match.imageUrl)}
                            >
                              {unlockingPhotoUrls.has(match.imageUrl) ? 'Unlocking…' : '🔒 Unlock (10 GHS)'}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="client-gallery-photo__details">
                        <span>{match.photographerName || 'Photographer'}</span>
                        {match.time && <time>{formatMessageTime(match.time, true)}</time>}
                        {!isLocked && (
                          <a
                            className="btn btn--primary client-gallery-photo__action"
                            href={imageSource}
                            download={fileName}
                          >
                            ⬇️ Download
                          </a>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : !aiMatchesError && !isAiMatchesLoading ? (
              <div className="empty">
                <span className="empty__title">No visual matches yet</span>
                <span className="empty__body">Matches will appear here when Gemini finds you in a photographer’s gallery.</span>
              </div>
            ) : null}
          </section>
        </section>
      )}

      <nav className="bottom-nav client-bottom-nav" aria-label="Client navigation">
        <div className="bottom-nav__inner">
          {[
            ['home', '⌂', 'Home'],
            ['search', '⌕', 'Search'],
            ['gallery', '▧', 'Gallery'],
            ['inbox', '✉', 'Inbox'],
            ['profile', '○', 'Profile'],
          ].map(([screen, icon, label]) => (
            <button
              key={screen}
              className={`bottom-nav__button${activeScreen === screen ? ' is-active' : ''}`}
              type="button"
              aria-current={activeScreen === screen ? 'page' : undefined}
              onClick={() => navigateToScreen(screen)}
            >
              <span className="bottom-nav__icon" aria-hidden="true">{icon}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>
      </nav>

      {visualSearchPhotographer && (
        <div className="client-action-dialog" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !isMatchingPhotos) {
            setVisualSearchPhotographer(null)
            setVisualSearchConsent(false)
          }
        }}>
          <section
            className="client-action-dialog__card client-visual-search-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="visualSearchDialogTitle"
          >
            <header className="client-action-dialog__head">
              <h2 id="visualSearchDialogTitle">
                Find My Photos · {visualSearchPhotographer.spot}
              </h2>
              <button
                className="sheet-close"
                type="button"
                onClick={() => {
                  setVisualSearchPhotographer(null)
                  setVisualSearchConsent(false)
                }}
                disabled={isMatchingPhotos}
                aria-label="Close visual search"
              >
                ×
              </button>
            </header>
            <p className="status-text">
              For this search, the reference image and this photographer’s gallery are sent to GPC and Google Gemini.
              Gemini may miss photos or return incorrect matches.
            </p>
            <label className="field__label reference-image-consent">
              <input
                type="checkbox"
                checked={visualSearchConsent}
                onChange={(event) => setVisualSearchConsent(event.target.checked)}
                disabled={isMatchingPhotos}
              />
              <span>I consent to sending these images to Google Gemini for this search.</span>
            </label>
            {visualSearchError && <p className="client-list-error" role="alert">{visualSearchError}</p>}
            {isMatchingPhotos && <p className="status-text" role="status">Searching this photographer’s gallery…</p>}
            <div className="client-action-dialog__actions client-visual-search-dialog__actions">
              <button
                className="btn btn--ghost"
                type="button"
                onClick={() => {
                  setVisualSearchPhotographer(null)
                  setVisualSearchConsent(false)
                }}
                disabled={isMatchingPhotos}
              >
                Cancel
              </button>
              {hasReferenceImage && (
                <button
                  className="btn btn--primary"
                  type="button"
                  onClick={() => void findMatchingPhotos(null, true)}
                  disabled={!visualSearchConsent || isMatchingPhotos}
                >
                  {isMatchingPhotos ? 'Searching…' : 'Use saved selfie'}
                </button>
              )}
              <button
                className="btn btn--primary"
                type="button"
                onClick={() => visualSearchInputRef.current?.click()}
                disabled={!visualSearchConsent || isMatchingPhotos}
              >
                {isMatchingPhotos ? 'Searching…' : hasReferenceImage ? 'Choose another selfie' : 'Choose selfie'}
              </button>
            </div>
          </section>
        </div>
      )}

      {isProfileOpen && (
        <div className="client-action-dialog" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setIsProfileOpen(false)
        }}>
          <section className="client-action-dialog__card" role="dialog" aria-modal="true" aria-labelledby="profileDialogTitle">
            <header className="client-action-dialog__head">
              <h2 id="profileDialogTitle">{profile?.spot || 'Photographer profile'}</h2>
              <button className="sheet-close" type="button" onClick={() => setIsProfileOpen(false)} aria-label="Close profile">×</button>
            </header>
            {isProfileLoading && <p className="status-text" role="status">Loading profile…</p>}
            {profileError && <p className="status-text client-list-error" role="alert">{profileError}</p>}
            {profile && (
              <>
                {profile.profilePhotoUrl && (
                  <img
                    className="profile-modal__photo"
                    src={profile.profilePhotoUrl}
                    alt={`${profile.spot || 'Photographer'} profile`}
                  />
                )}
                <p className="status-text">{profile.bio || 'No profile bio provided.'}</p>
                <p className="status-text">
                  {profile.hourlyRate > 0 ? `GHS ${Number(profile.hourlyRate).toLocaleString()} / hr` : 'Rate not provided'}
                </p>
                <p className="status-text">{profile.online ? '● Online' : 'Offline'}</p>
              </>
            )}
            <div className="client-action-dialog__actions">
              <button className="btn btn--ghost" type="button" onClick={() => setIsProfileOpen(false)}>Close</button>
            </div>
          </section>
        </div>
      )}

      {bookingPhotographer && (
        <div className="client-action-dialog" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setBookingPhotographer(null)
        }}>
          <form className="client-action-dialog__card" onSubmit={submitBooking} aria-labelledby="bookingDialogTitle">
            <header className="client-action-dialog__head">
              <h2 id="bookingDialogTitle">Book {bookingPhotographer.spot || 'photographer'}</h2>
              <button className="sheet-close" type="button" onClick={() => setBookingPhotographer(null)} aria-label="Close booking form">×</button>
            </header>
            <label className="field">
              <span className="field__label">Event date</span>
              <input className="input" type="date" name="date" min={TODAY_UTC} required />
            </label>
            <label className="field">
              <span className="field__label">Event time</span>
              <input className="input" type="time" name="time" required />
            </label>
            <label className="field">
              <span className="field__label">Event details</span>
              <textarea className="input" name="details" minLength="3" maxLength="1000" required />
            </label>
            {bookingError && <p className="status-text client-action-dialog__error" role="alert">{bookingError}</p>}
            <div className="client-action-dialog__actions">
              <button className="btn btn--ghost" type="button" onClick={() => setBookingPhotographer(null)}>Cancel</button>
              <button className="btn btn--primary" type="submit" disabled={isBooking}>
                {isBooking ? 'Sending…' : 'Send booking request'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  )
}

export default ClientDashboard
