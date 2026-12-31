import { useCallback, useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { useNavigate } from 'react-router-dom'
import EmailVerificationNotice from './EmailVerificationNotice.jsx'
import Avatar from './Avatar.jsx'
import BottomSheet from './BottomSheet.jsx'
import { useOverlayBackHandler } from '../lib/useOverlayBackHandler.js'
import CreatorAvailabilityControls from './CreatorAvailabilityControls.jsx'
import SwitchProfileSheet from './SwitchProfileSheet.jsx'
import { compressPostPhoto } from '../photographerImageCompression.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { CURRENCY_SYMBOL, PAYMENTS_ENABLED } from '../config.js'
import './ProfilePanel.css'

function normalizeDisplayName(value) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ')
}

function displayNameError(value) {
  const normalized = normalizeDisplayName(value)
  if (/[<>]/u.test(normalized)) return 'Display name must be plain text.'
  if (!/[\p{L}\p{N}]/u.test(normalized)) {
    return 'Display name must include a letter or number.'
  }
  const length = Array.from(normalized).length
  return length < 2 || length > 40
    ? 'Display name must be 2 to 40 characters.'
    : ''
}

function formatBookingDate(booking) {
  return [booking.date, booking.time].filter(Boolean).join(' · ')
}

// Profile shows one row of posts; "View all" opens them in a sheet.
const PROFILE_POSTS_PREVIEW_COUNT = 3

async function fetchCreatorData() {
  const data = await requestJson('/bookings?includePairing=1')
  return Array.isArray(data.bookings) ? data.bookings : []
}

export default function ProfilePanel({
  user,
  pendingFriendRequests = 0,
  friendCount = null,
  onCreatePost,
  onIdentityChanged,
}) {
  const navigate = useNavigate()
  const activeIdentity = user?.activeIdentity
  const isCreator = activeIdentity?.type === 'creator'
  const hasCreatorProfile = user?.creatorProfileExists === true || isCreator
  const displayName = isCreator
    ? activeIdentity?.businessName || user?.creatorProfile?.businessName || 'Creator profile'
    : user?.spot || activeIdentity?.name || user?.username || 'Personal profile'
  const profileBio = isCreator
    ? user?.creatorProfile?.bio || ''
    : user?.bio || ''
  const displayPhoto = isCreator
    ? activeIdentity?.profilePhotoUrl || user?.creatorProfile?.profilePhotoUrl
    : activeIdentity?.photoUrl
  const [actionError, setActionError] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [isSwitchSheetOpen, setIsSwitchSheetOpen] = useState(false)
  const [bookings, setBookings] = useState([])
  const [bookingQr, setBookingQr] = useState({})
  const [personalBookingsError, setPersonalBookingsError] = useState('')
  const [personalBookingsLoadedIdentity, setPersonalBookingsLoadedIdentity] = useState(null)
  const [creatorDataError, setCreatorDataError] = useState('')
  const [creatorDataLoadedIdentity, setCreatorDataLoadedIdentity] = useState(null)
  const [profilePosts, setProfilePosts] = useState({
    identityId: null,
    posts: [],
    count: 0,
    error: '',
  })
  const [isEditingProfile, setIsEditingProfile] = useState(false)
  const [isPostsSheetOpen, setIsPostsSheetOpen] = useState(false)
  const [displayNameDraft, setDisplayNameDraft] = useState(displayName)
  const [bioDraft, setBioDraft] = useState(profileBio)
  const [profileFieldErrors, setProfileFieldErrors] = useState({})
  const [profileSaveError, setProfileSaveError] = useState('')
  const [profilePhotoError, setProfilePhotoError] = useState('')
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false)
  const photoInputRef = useRef(null)
  const hourlyRateMinor = user?.creatorProfile?.hourlyRateMinor
  const hourlyPriceLabel = Number.isSafeInteger(hourlyRateMinor) && hourlyRateMinor > 0
    ? ` (${CURRENCY_SYMBOL}${hourlyRateMinor / 100}/hr)`
    : ''
  const posts = profilePosts.identityId === activeIdentity?.id
    ? profilePosts.posts
    : []
  const postsError = profilePosts.identityId === activeIdentity?.id
    ? profilePosts.error
    : ''
  const isLoadingPosts = Boolean(activeIdentity?.id) &&
    profilePosts.identityId !== activeIdentity.id
  const visiblePosts = posts.slice(0, PROFILE_POSTS_PREVIEW_COUNT)
  const isLoadingCreatorData = isCreator && user?.emailVerified &&
    creatorDataLoadedIdentity !== activeIdentity?.id
  const showEmptyBookings = Boolean(user?.emailVerified &&
    personalBookingsLoadedIdentity === activeIdentity?.id &&
    !personalBookingsError && bookings.length === 0)
  const postsCount = profilePosts.identityId === activeIdentity?.id
    ? (Number.isInteger(profilePosts.count) ? profilePosts.count : posts.length)
    : 0
  const bookingsLoaded = isCreator
    ? creatorDataLoadedIdentity === activeIdentity?.id
    : personalBookingsLoadedIdentity === activeIdentity?.id

  useEffect(() => {
    if (!activeIdentity?.id) return
    let active = true
    requestJson('/api/profile/posts')
      .then((data) => {
        if (!active) return
        if (!Array.isArray(data.posts)) {
          throw new Error('The profile posts response was invalid.')
        }
        setProfilePosts({
          identityId: activeIdentity.id,
          posts: data.posts,
          count: Number.isInteger(data.count) ? data.count : data.posts.length,
          error: '',
        })
      })
      .catch((error) => {
        if (!active) return
        setProfilePosts({
          identityId: activeIdentity.id,
          posts: [],
          count: 0,
          error: getErrorMessage(error, 'Could not load profile posts.'),
        })
      })
    return () => {
      active = false
    }
  }, [activeIdentity?.id])

  useEffect(() => {
    if (isCreator || !user?.emailVerified || activeIdentity?.type !== 'personal') {
      return
    }
    let active = true
    requestJson('/bookings?includePairing=1')
      .then((data) => {
        if (!active) return
        setBookings(Array.isArray(data.bookings) ? data.bookings : [])
        setPersonalBookingsError('')
        setPersonalBookingsLoadedIdentity(activeIdentity.id)
      })
      .catch((error) => {
        if (!active) return
        setPersonalBookingsError(getErrorMessage(error, 'Could not load bookings.'))
        setPersonalBookingsLoadedIdentity(activeIdentity.id)
      })
    return () => {
      active = false
    }
  }, [activeIdentity?.id, activeIdentity?.type, isCreator, user?.emailVerified])

  const loadCreatorData = useCallback(async () => {
    if (!isCreator || !user?.emailVerified) return
    try {
      const creatorBookings = await fetchCreatorData()
      setBookings(creatorBookings)
      setCreatorDataError('')
    } catch (error) {
      setCreatorDataError(getErrorMessage(error, 'Could not load bookings.'))
    } finally {
      setCreatorDataLoadedIdentity(activeIdentity?.id)
    }
  }, [activeIdentity?.id, isCreator, user?.emailVerified])

  useEffect(() => {
    if (!isCreator || !user?.emailVerified || !activeIdentity?.id) {
      return
    }
    let active = true
    fetchCreatorData()
      .then((creatorBookings) => {
        if (!active) return
        setBookings(creatorBookings)
        setCreatorDataError('')
        setCreatorDataLoadedIdentity(activeIdentity.id)
      })
      .catch((error) => {
        if (!active) return
        setCreatorDataError(getErrorMessage(error, 'Could not load bookings.'))
        setCreatorDataLoadedIdentity(activeIdentity.id)
      })
    return () => {
      active = false
    }
  }, [activeIdentity?.id, isCreator, user?.emailVerified])

  async function switchIdentity(identityType) {
    if (busyAction) return
    setActionError('')
    setActionNotice('')
    setBusyAction('identity')
    try {
      await requestJson('/api/identity', {
        method: 'POST',
        body: JSON.stringify({ identityType }),
      })
      await onIdentityChanged?.()
      setActionNotice(`Switched to your ${identityType === 'creator' ? 'Creator' : 'personal'} profile.`)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not switch profiles.'))
    } finally {
      setBusyAction('')
    }
  }

  async function updateCreatorAvailability(available, duration, extend = false) {
    if (!user?.emailVerified) return
    setActionError('')
    setActionNotice('')
    setBusyAction('availability')
    try {
      await requestJson('/api/availability', {
        method: 'POST',
        body: JSON.stringify({
          available,
          ...(available ? { duration, ...(extend ? { extend: true } : {}) } : {}),
        }),
      })
      await onIdentityChanged?.()
      setActionNotice(available ? 'Your Creator availability was updated.' : 'You are hidden from the Map.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update availability.'))
    } finally {
      setBusyAction('')
    }
  }

  async function toggleBookings() {
    if (!user?.emailVerified) return
    const nextAcceptBookings = user.creatorProfile?.acceptBookings !== true
    setActionError('')
    setActionNotice('')
    setBusyAction('bookings-setting')
    try {
      await requestJson('/api/creator-profile/bookings', {
        method: 'POST',
        body: JSON.stringify({ acceptBookings: nextAcceptBookings }),
      })
      await onIdentityChanged?.()
      setActionNotice(nextAcceptBookings
        ? 'Booking requests are on.'
        : 'Booking requests are off.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update booking settings.'))
    } finally {
      setBusyAction('')
    }
  }

  async function payBooking(booking) {
    setActionError('')
    setBusyAction(`payment-${booking.id}`)
    try {
      const data = await requestJson(`/bookings/${booking.id}/pay-demo`, { method: 'POST' })
      setBookings((current) => current.map((entry) => (entry.id === booking.id
        ? {
            ...entry,
            paymentStatus: data.paymentStatus || 'paid',
            paidAt: data.paidAt || entry.paidAt || null,
            pairing: data.pairing || entry.pairing,
          }
        : entry)))
      setActionNotice('Demo verification confirmed — your QR code is ready.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not complete demo verification.'))
    } finally {
      setBusyAction('')
    }
  }

  async function connectBooking(booking) {
    setActionError('')
    setBusyAction(`pairing-${booking.id}`)
    try {
      const data = await requestJson('/api/pair/claim', {
        method: 'POST',
        body: JSON.stringify({ bookingId: booking.id }),
      })
      navigate(`/connected/${data.pairingId}`)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not connect with this creator.'))
    } finally {
      setBusyAction('')
    }
  }

  async function showBookingQr(booking) {
    if (bookingQr[booking.id]) {
      setBookingQr((current) => {
        const next = { ...current }
        delete next[booking.id]
        return next
      })
      return
    }
    setActionError('')
    setBusyAction(`pairing-${booking.id}`)
    try {
      const data = await requestJson('/api/settings/pairing/booking', {
        method: 'POST',
        body: JSON.stringify({ bookingId: booking.id }),
      })
      let url = ''
      try {
        url = await QRCode.toDataURL(
          `${window.location.origin}/pair/${data.token}`,
          { width: 200, margin: 1 },
        )
      } catch {
        url = ''
      }
      setBookingQr((current) => ({
        ...current,
        [booking.id]: { url, code: data.code, pairingId: data.pairingId },
      }))
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not create a QR code for this booking.'))
    } finally {
      setBusyAction('')
    }
  }

  async function respondToBooking(bookingId, status) {
    if (busyAction) return
    setActionError('')
    setActionNotice('')
    setBusyAction(`booking-${bookingId}`)
    try {
      await requestJson(`/bookings/${bookingId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      })
      await loadCreatorData()
      setActionNotice(`Booking ${status}.`)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update this booking.'))
    } finally {
      setBusyAction('')
    }
  }

  async function completeBooking(bookingId) {
    if (busyAction) return
    setActionError('')
    setActionNotice('')
    setBusyAction(`booking-${bookingId}`)
    try {
      await requestJson(`/bookings/${bookingId}/complete`, { method: 'POST' })
      await loadCreatorData()
      setActionNotice('Booking marked complete.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not complete this booking.'))
    } finally {
      setBusyAction('')
    }
  }

  async function saveProfile(event) {
    event.preventDefault()
    const nextDisplayName = normalizeDisplayName(displayNameDraft)
    const nextBio = bioDraft.trim()
    const errors = {}
    const bioLength = Array.from(nextBio).length
    const displayNameValidation = displayNameError(nextDisplayName)
    if (displayNameValidation) errors.displayName = displayNameValidation
    if (bioLength > 200) {
      errors.bio = 'Bio must be 200 characters or fewer.'
    }
    setProfileFieldErrors(errors)
    setProfileSaveError('')
    if (Object.keys(errors).length > 0) return

    setIsSavingProfile(true)
    try {
      const data = await requestJson('/api/profile', {
        method: 'POST',
        body: JSON.stringify({ displayName: nextDisplayName, bio: nextBio }),
      })
      if (!data?.ok) throw new Error('Your profile was not saved.')
      await onIdentityChanged?.()
      setIsEditingProfile(false)
      setActionNotice('Profile saved.')
    } catch (error) {
      setProfileSaveError(getErrorMessage(error, 'Could not save your profile.'))
    } finally {
      setIsSavingProfile(false)
    }
  }

  async function changeProfilePhoto(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setProfilePhotoError('')
    setIsUploadingPhoto(true)
    try {
      const profilePhoto = await compressPostPhoto(file)
      const data = await requestJson('/profile/photo', {
        method: 'POST',
        body: JSON.stringify({ profilePhoto }),
      })
      if (!data?.ok) throw new Error('Your profile photo was not saved.')
      await onIdentityChanged?.()
      setActionNotice('Profile photo updated.')
    } catch (error) {
      setProfilePhotoError(getErrorMessage(error, 'Could not update your profile photo.'))
    } finally {
      setIsUploadingPhoto(false)
    }
  }

  function beginProfileEdit() {
    setDisplayNameDraft(displayName)
    setBioDraft(profileBio)
    setProfileFieldErrors({})
    setProfileSaveError('')
    setIsEditingProfile(true)
  }

  const handleCloseSwitchSheet = useCallback(() => {
    setIsSwitchSheetOpen(false)
  }, [])

  useOverlayBackHandler(isPostsSheetOpen, () => setIsPostsSheetOpen(false))

  return (
    <section className="account-panel" aria-label="Profile">
      <header className="account-panel__header">
        <div>
          <p className="account-panel__eyebrow">YOUR PROFILE</p>
          <h2>Profile</h2>
        </div>
        <button
          aria-label="Open settings"
          className="account-panel__menu-button"
          onClick={() => navigate('/settings')}
          type="button"
        >
          <svg aria-hidden="true" height="20" viewBox="0 0 24 24" width="20">
            <path
              d="M4 7h16M4 12h16M4 17h16"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="2.2"
            />
          </svg>
        </button>
      </header>

      <section className="account-panel__identity" aria-label="Profile details">
        <div className="account-panel__identity-main">
          <div className="account-panel__avatar-wrap">
            <button
              aria-label={isUploadingPhoto ? 'Uploading profile photo' : 'Change photo'}
              className="account-panel__avatar-button"
              disabled={isUploadingPhoto}
              onClick={() => photoInputRef.current?.click()}
              type="button"
            >
              <span className="account-panel__avatar-ring">
                <Avatar
                  className="identity-avatar"
                  name={displayName}
                  photoUrl={displayPhoto}
                  role={isCreator ? 'creator' : 'student'}
                />
              </span>
              <span className="account-panel__avatar-badge" aria-hidden="true">
                <svg height="15" viewBox="0 0 24 24" width="15">
                  <path
                    d="M4 8.5A1.5 1.5 0 0 1 5.5 7h1.7l1.6-2.2A1 1 0 0 1 9.6 4.3h4.8a1 1 0 0 1 .8.5L16.8 7h1.7A1.5 1.5 0 0 1 20 8.5v8A1.5 1.5 0 0 1 18.5 18h-13A1.5 1.5 0 0 1 4 16.5v-8Z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  />
                  <circle cx="12" cy="12.6" fill="none" r="3.2" stroke="currentColor" strokeWidth="1.8" />
                </svg>
              </span>
              <span className="sr-only">{isUploadingPhoto ? 'Uploading…' : 'Change photo'}</span>
            </button>
            <input
              ref={photoInputRef}
              accept="image/jpeg,image/png,image/webp"
              aria-label="Upload profile photo"
              className="account-panel__photo-input"
              disabled={isUploadingPhoto}
              onChange={(event) => void changeProfilePhoto(event)}
              type="file"
            />
          </div>
          <div className="account-panel__stats" aria-label="Profile summary">
            <div className="account-panel__stat">
              <strong>{postsCount}</strong>
              <span>Posts</span>
            </div>
            <button
              aria-describedby={!isCreator ? undefined : 'friends-personal-hint'}
              aria-label={!isCreator && pendingFriendRequests > 0
                ? `Friends, ${pendingFriendRequests} pending friend request${pendingFriendRequests === 1 ? '' : 's'}`
                : 'Friends'}
              className="account-panel__friends-chip account-panel__stat account-panel__stat-button"
              disabled={isCreator}
              onClick={() => navigate('/friends')}
              type="button"
            >
              <strong>
                {Number.isInteger(friendCount) ? friendCount : '—'}
                {!isCreator && pendingFriendRequests > 0 && (
                  <span className="account-panel__friends-badge">
                    <span aria-hidden="true">
                      {pendingFriendRequests > 99 ? '99+' : pendingFriendRequests}
                    </span>
                  </span>
                )}
              </strong>
              <span>Friends</span>
            </button>
            <div className="account-panel__stat">
              <strong>{bookingsLoaded ? bookings.length : '—'}</strong>
              <span>Bookings</span>
            </div>
          </div>
        </div>
        <div className="account-panel__identity-copy">
          <strong>{displayName}</strong>
          <span className="account-panel__username">@{user?.username}</span>
          <span>{isCreator ? 'Digital Creator' : 'Personal profile · Student'}</span>
          {isCreator && user?.creatorProfile?.category && (
            <span>{user.creatorProfile.category}</span>
          )}
          {profileBio && <p>{profileBio}</p>}
        </div>
        <div className="account-panel__identity-actions">
          <button
            className="account-panel__edit-button"
            onClick={beginProfileEdit}
            type="button"
          >
            Edit profile
          </button>
        </div>
      </section>
      {isCreator && (
        <p className="account-panel__friends-hint" id="friends-personal-hint">
          Switch to your Personal profile to manage friends.
        </p>
      )}

      {profilePhotoError && (
        <p className="account-panel__error" role="alert">{profilePhotoError}</p>
      )}

      {hasCreatorProfile && (
        <div className="profile-identity-toggle">
          <div className="profile-identity-toggle__segments" aria-label="Profile identity">
            <button
              aria-pressed={!isCreator}
              className={!isCreator ? 'is-active' : ''}
              onClick={() => {
                if (isCreator) setIsSwitchSheetOpen(true)
              }}
              type="button"
            >Personal</button>
            <button
              aria-pressed={isCreator}
              className={isCreator ? 'is-active' : ''}
              onClick={() => {
                if (!isCreator) setIsSwitchSheetOpen(true)
              }}
              type="button"
            >Creator</button>
          </div>
          <button
            className="account-panel__switch-profile"
            onClick={() => setIsSwitchSheetOpen(true)}
            type="button"
          >Switch profile</button>
        </div>
      )}

      {!user?.emailVerified && <EmailVerificationNotice email={user?.email} />}

      {isEditingProfile && (
        <form className="profile-edit-card" onSubmit={(event) => void saveProfile(event)}>
          <h3>Edit profile</h3>
          <label htmlFor="profile-display-name">Display name</label>
          <input
            aria-describedby={profileFieldErrors.displayName
              ? 'profile-name-error profile-name-hint'
              : 'profile-name-hint'}
            aria-invalid={Boolean(profileFieldErrors.displayName)}
            autoComplete="name"
            id="profile-display-name"
            type="text"
            onChange={(event) => {
              const nextValue = event.target.value
              setDisplayNameDraft(nextValue)
              setProfileFieldErrors((current) => ({
                ...current,
                displayName: displayNameError(nextValue),
              }))
              setProfileSaveError('')
            }}
            value={displayNameDraft}
          />
          {profileFieldErrors.displayName && (
            <p className="profile-edit-card__error" id="profile-name-error" role="alert">
              {profileFieldErrors.displayName}
            </p>
          )}
          <span className="profile-edit-card__hint" id="profile-name-hint">
            2–40 characters. Plain text; repeated spaces are collapsed. Don't put your address or location here.
          </span>

          <label htmlFor="profile-bio">Bio</label>
          <textarea
            aria-describedby={profileFieldErrors.bio ? 'profile-bio-error profile-bio-count' : 'profile-bio-count'}
            aria-invalid={Boolean(profileFieldErrors.bio)}
            id="profile-bio"
            onChange={(event) => {
              const nextValue = event.target.value
              setBioDraft(nextValue)
              setProfileFieldErrors((current) => ({
                ...current,
                bio: Array.from(nextValue.trim()).length > 200
                  ? 'Bio must be 200 characters or fewer.'
                  : '',
              }))
              setProfileSaveError('')
            }}
            rows={4}
            value={bioDraft}
          />
          <span className="profile-edit-card__counter" id="profile-bio-count">
            {Array.from(bioDraft).length}/200
          </span>
          {profileFieldErrors.bio && (
            <p className="profile-edit-card__error" id="profile-bio-error" role="alert">
              {profileFieldErrors.bio}
            </p>
          )}
          {profileSaveError && (
            <p className="profile-edit-card__error" role="alert">{profileSaveError}</p>
          )}
          <div className="profile-edit-card__actions">
            <button
              className="profile-edit-card__cancel"
              disabled={isSavingProfile}
              onClick={() => {
                setIsEditingProfile(false)
                setProfileFieldErrors({})
                setProfileSaveError('')
              }}
              type="button"
            >
              Cancel
            </button>
            <button className="profile-edit-card__save" disabled={isSavingProfile} type="submit">
              {isSavingProfile ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}

      {isCreator ? (
        <div className="creator-tools">
          <section className="creator-tools__section creator-availability">
            <h3>Creator availability</h3>
            <CreatorAvailabilityControls
              available={user?.creatorProfile?.available === true}
              availableUntil={user?.creatorProfile?.availableUntil}
              busy={busyAction === 'availability'}
              emailVerified={user?.emailVerified === true}
              onExtend={(duration) => updateCreatorAvailability(true, duration, true)}
              onHide={() => updateCreatorAvailability(false)}
              onStart={(duration) => updateCreatorAvailability(true, duration)}
            />
            {actionError && <p className="creator-tools__error" role="alert">{actionError}</p>}
          </section>

          <section className="profile-content-card" aria-label="Portfolio Highlights">
            <h3>Portfolio Highlights</h3>
            {postsError && <p className="creator-tools__error" role="alert">{postsError}</p>}
            {isLoadingPosts ? (
              <p className="profile-card__muted">Loading your posts…</p>
            ) : posts.length > 0 ? (
              <>
                <div className="profile-post-grid" aria-label="Portfolio Highlights">
                  {visiblePosts.map((post) => (
                    <img
                      key={post.id}
                      alt={post.caption || 'Creator post'}
                      decoding="async"
                      height="120"
                      loading="lazy"
                      src={post.photoUrl}
                      width="120"
                    />
                  ))}
                </div>
                {posts.length > PROFILE_POSTS_PREVIEW_COUNT && (
                  <button
                    aria-haspopup="dialog"
                    className="profile-posts__toggle"
                    onClick={() => setIsPostsSheetOpen(true)}
                    type="button"
                  >
                    {`View all ${posts.length} posts`}
                  </button>
                )}
              </>
            ) : !postsError && (
              <div className="profile-content-card__empty">
                <p>Share your first post to get started.</p>
                <button className="account-panel__primary" onClick={onCreatePost} type="button">
                  Create a post
                </button>
              </div>
            )}
          </section>

          <section className="creator-tools__section profile-bookings">
            <div className="creator-tools__heading">
              <div>
                <h3>Bookings</h3>
                <p>
                  {user.creatorProfile?.acceptBookings
                    ? `Bookings: on${hourlyPriceLabel}`
                    : 'Booking requests are turned off.'}
                </p>
                <p className="creator-tools__muted">
                  {PAYMENTS_ENABLED
                    ? 'Creators set their own prices. Payment is arranged directly between you and the creator. TheUniGallery does not process payments.'
                    : 'Creators set their own prices. Payment is arranged directly between you and the creator. TheUniGallery does not process payments.'}
                </p>
              </div>
              <button
                aria-label={`Turn booking requests ${user.creatorProfile?.acceptBookings ? 'off' : 'on'}`}
                aria-pressed={user.creatorProfile?.acceptBookings === true}
                className={`availability-toggle${user.creatorProfile?.acceptBookings ? ' is-on' : ''}`}
                disabled={!user?.emailVerified || busyAction === 'bookings-setting'}
                onClick={() => void toggleBookings()}
                type="button"
              >
                {busyAction === 'bookings-setting'
                  ? 'Saving…'
                  : user.creatorProfile?.acceptBookings
                    ? 'On'
                    : 'Off'}
              </button>
            </div>
            {creatorDataError && <p className="creator-tools__error" role="alert">{creatorDataError}</p>}
            {isLoadingCreatorData && <p className="creator-tools__muted">Loading bookings…</p>}
            {!isLoadingCreatorData && bookings.length === 0 && !creatorDataError && (
              <p className="creator-tools__muted">No booking requests yet.</p>
            )}
            {bookings.map((booking) => (
              <article className="booking-card" key={booking.id}>
                <strong>{booking.clientName || 'Student'}</strong>
                {booking.clientUsername && (
                  <small className="booking-card__username">@{booking.clientUsername}</small>
                )}
                <span>{formatBookingDate(booking)} · {booking.status}</span>
                {booking.unavailable ? (
                  <p>This booking is currently unavailable.</p>
                ) : (
                  <p>{booking.details}</p>
                )}
                {booking.pairing?.status === 'claimed' && (
                  <p className="booking-card__hint">
                    Paired with {booking.pairing.studentName || 'this student'} — they can
                    see your paired photos.
                  </p>
                )}
                {PAYMENTS_ENABLED && booking.paymentStatus !== 'paid' && booking.pairing?.status !== 'claimed' && (
                  <p className="booking-card__hint">
                    Awaiting student verification (demo) — the QR code generates after they verify.
                  </p>
                )}
                {(!PAYMENTS_ENABLED || booking.paymentStatus === 'paid') && booking.pairing?.status !== 'claimed' && booking.status === 'accepted' && (
                  <>
                    <div className="booking-card__actions">
                      <button
                        disabled={Boolean(busyAction)}
                        onClick={() => void showBookingQr(booking)}
                        type="button"
                      >
                        {bookingQr[booking.id] ? 'Hide QR code' : 'Show QR code'}
                      </button>
                    </div>
                    {bookingQr[booking.id] && (
                      <div className="booking-card__qr">
                        {bookingQr[booking.id].url && (
                          <img
                            alt={`QR code for ${booking.clientName || 'student'}`}
                            src={bookingQr[booking.id].url}
                          />
                        )}
                        <p>{bookingQr[booking.id].code}</p>
                      </div>
                    )}
                  </>
                )}
                {!booking.unavailable && booking.status === 'pending' && (
                  <div className="booking-card__actions">
                    <button
                      disabled={Boolean(busyAction)}
                      onClick={() => void respondToBooking(booking.id, 'accepted')}
                      type="button"
                    >
                      Accept
                    </button>
                    <button
                      disabled={Boolean(busyAction)}
                      onClick={() => void respondToBooking(booking.id, 'declined')}
                      type="button"
                    >
                      Decline
                    </button>
                  </div>
                )}
                {!booking.unavailable && booking.status === 'accepted' && (
                  <>
                    {!booking.canMarkComplete && (
                      <p className="booking-card__hint">
                        Completion is available after the scheduled time in Ghana.
                      </p>
                    )}
                    <div className="booking-card__actions">
                      <button
                        disabled={!booking.canMarkComplete || Boolean(busyAction)}
                        onClick={() => void completeBooking(booking.id)}
                        type="button"
                      >
                        {busyAction === `booking-${booking.id}` ? 'Completing…' : 'Mark complete'}
                      </button>
                    </div>
                  </>
                )}
              </article>
            ))}
            <button
              className="account-panel__secondary"
              onClick={() => navigate('/creator-setup', { state: { from: '/home' } })}
              type="button"
            >
              Edit Creator Profile
            </button>
          </section>
        </div>
      ) : (
        <>
          <section className="profile-content-card" aria-label="My posts">
            <h3>My posts</h3>
            {postsError && <p className="creator-tools__error" role="alert">{postsError}</p>}
            {isLoadingPosts ? (
              <p className="profile-card__muted">Loading your posts…</p>
            ) : posts.length > 0 ? (
              <>
                <div className="profile-post-grid" aria-label="My posts">
                  {visiblePosts.map((post) => (
                    <img
                      key={post.id}
                      alt={post.caption || 'Personal post'}
                      decoding="async"
                      height="120"
                      loading="lazy"
                      src={post.photoUrl}
                      width="120"
                    />
                  ))}
                </div>
                {posts.length > PROFILE_POSTS_PREVIEW_COUNT && (
                  <button
                    aria-haspopup="dialog"
                    className="profile-posts__toggle"
                    onClick={() => setIsPostsSheetOpen(true)}
                    type="button"
                  >
                    {`View all ${posts.length} posts`}
                  </button>
                )}
              </>
            ) : !postsError && (
              <div className="profile-content-card__empty">
                <p>Share your first post to get started.</p>
                <button className="account-panel__primary" onClick={onCreatePost} type="button">
                  Create a post
                </button>
              </div>
            )}
          </section>

          <section
            className={`creator-tools__section profile-bookings${showEmptyBookings ? ' profile-bookings--compact' : ''}`}
            aria-labelledby="personal-bookings-title"
          >
            <h3 id="personal-bookings-title">Bookings</h3>
            {!user?.emailVerified && (
              <p className="creator-tools__muted">Verify your email to view bookings.</p>
            )}
            {personalBookingsError && (
              <p className="account-panel__error" role="alert">{personalBookingsError}</p>
            )}
            {user?.emailVerified && personalBookingsLoadedIdentity !== activeIdentity?.id && (
              <p className="creator-tools__muted">Loading bookings…</p>
            )}
            {bookings.map((booking) => (
              <article className="booking-card" key={booking.id}>
                <strong>{booking.photographerName || 'Creator'}</strong>
                {booking.photographerUsername && (
                  <small className="booking-card__username">
                    @{booking.photographerUsername}
                  </small>
                )}
                {booking.unavailable ? (
                  <p>This booking is currently unavailable.</p>
                ) : (
                  <>
                    <span>{formatBookingDate(booking)} · {booking.status}</span>
                    <p>{booking.details}</p>
                  </>
                )}
                {PAYMENTS_ENABLED && booking.paymentStatus !== 'paid' && booking.pairing?.status !== 'claimed' && (
                  <>
                    <div className="booking-card__actions">
                      <button
                        disabled={busyAction === `payment-${booking.id}`}
                        onClick={() => void payBooking(booking)}
                        type="button"
                      >
                        {busyAction === `payment-${booking.id}`
                          ? 'Verifying…'
                          : 'Verify (Demo)'}
                      </button>
                    </div>
                    <p className="booking-card__hint">
                      Demo verification — no real money moves. Your QR code is generated after verification.
                    </p>
                  </>
                )}
                {(!PAYMENTS_ENABLED || booking.paymentStatus === 'paid') && booking.pairing?.status !== 'claimed' && booking.status === 'accepted' && (
                  <div className="booking-card__actions">
                    <button
                      disabled={busyAction === `pairing-${booking.id}`}
                      onClick={() => void connectBooking(booking)}
                      type="button"
                    >
                      {busyAction === `pairing-${booking.id}`
                        ? 'Connecting…'
                        : `Connect with ${booking.photographerName || 'creator'}`}
                    </button>
                  </div>
                )}
                {booking.pairing?.status === 'claimed' && (
                  <div className="booking-card__actions">
                    <button
                      onClick={() => navigate(`/connected/${booking.pairing.id}`)}
                      type="button"
                    >
                      View shared photos
                    </button>
                  </div>
                )}
              </article>
            ))}
            {showEmptyBookings && (
              <p className="creator-tools__muted profile-bookings__empty">No bookings yet.</p>
            )}
          </section>
        </>
      )}

      {actionError && <p className="account-panel__error" role="alert">{actionError}</p>}
      {actionNotice && <p className="account-panel__notice" role="status">{actionNotice}</p>}
      {isPostsSheetOpen && (
        <BottomSheet
          className="my-posts-sheet"
          eyebrow={isCreator ? 'PORTFOLIO' : 'MY POSTS'}
          onClose={() => setIsPostsSheetOpen(false)}
          title={isCreator ? 'Portfolio Highlights' : 'My posts'}
        >
          {posts.length === 0 ? (
            <p className="my-posts-sheet__detail">
              {isCreator
                ? 'No portfolio posts yet.'
                : 'You haven’t posted anything yet.'}
            </p>
          ) : (
            <>
              <p className="my-posts-sheet__count">{posts.length} posts</p>
              <div
                className="profile-post-grid"
                aria-label={isCreator ? 'Portfolio Highlights' : 'My posts'}
              >
                {posts.map((post) => (
                  <img
                    key={post.id}
                    alt={post.caption || (isCreator ? 'Creator post' : 'Personal post')}
                    decoding="async"
                    height="120"
                    loading="lazy"
                    src={post.photoUrl}
                    width="120"
                  />
                ))}
              </div>
            </>
          )}
        </BottomSheet>
      )}
      {isSwitchSheetOpen && hasCreatorProfile && (
        <SwitchProfileSheet
          activeType={activeIdentity?.type}
          busy={busyAction === 'identity'}
          onClose={handleCloseSwitchSheet}
          onEditCreator={() => {
            setIsSwitchSheetOpen(false)
            navigate('/creator-setup', { state: { from: '/home' } })
          }}
          onSelect={(identityType) => {
            setIsSwitchSheetOpen(false)
            void switchIdentity(identityType)
          }}
          personalPostCount={isCreator
            ? (user?.personalPostCount || 0)
            : (user?.personalPostCount || posts.length)}
          user={user}
        />
      )}
    </section>
  )
}
