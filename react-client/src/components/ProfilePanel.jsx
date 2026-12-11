import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import EmailVerificationNotice from './EmailVerificationNotice.jsx'
import Avatar from './Avatar.jsx'
import SwitchProfileSheet from './SwitchProfileSheet.jsx'
import { compressPostPhoto } from '../photographerImageCompression.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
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

async function fetchCreatorData() {
  const data = await requestJson('/bookings')
  return Array.isArray(data.bookings) ? data.bookings : []
}

export default function ProfilePanel({
  user,
  onCreatePost,
  onIdentityChanged,
  onLogout,
  logoutError = '',
  isLoggingOut = false,
}) {
  const navigate = useNavigate()
  const activeIdentity = user?.activeIdentity
  const isCreator = activeIdentity?.type === 'creator'
  const hasCreatorProfile = user?.creatorProfileExists === true || isCreator
  const hasLegacyCreatorData = !hasCreatorProfile &&
    user?.role === 'client' &&
    (user.acceptBookings || user.verified)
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
  const [displayNameDraft, setDisplayNameDraft] = useState(displayName)
  const [bioDraft, setBioDraft] = useState(profileBio)
  const [profileFieldErrors, setProfileFieldErrors] = useState({})
  const [profileSaveError, setProfileSaveError] = useState('')
  const [profilePhotoError, setProfilePhotoError] = useState('')
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false)
  const photoInputRef = useRef(null)
  const hasHourlyPrice = Number.isSafeInteger(user?.creatorProfile?.hourlyRateMinor) &&
    user.creatorProfile.hourlyRateMinor > 0
  const posts = profilePosts.identityId === activeIdentity?.id
    ? profilePosts.posts
    : []
  const postsError = profilePosts.identityId === activeIdentity?.id
    ? profilePosts.error
    : ''
  const isLoadingPosts = Boolean(activeIdentity?.id) &&
    profilePosts.identityId !== activeIdentity.id
  const isLoadingCreatorData = isCreator && user?.emailVerified &&
    creatorDataLoadedIdentity !== activeIdentity?.id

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
    requestJson('/bookings')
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

  async function toggleAvailability() {
    if (!user?.emailVerified) return
    const nextAvailable = user.creatorProfile?.available !== true
    setActionError('')
    setActionNotice('')
    setBusyAction('availability')
    try {
      await requestJson('/api/availability', {
        method: 'POST',
        body: JSON.stringify({ available: nextAvailable }),
      })
      await onIdentityChanged?.()
      setActionNotice('Availability updated.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update availability.'))
    } finally {
      setBusyAction('')
    }
  }

  const [sharingDuration, setSharingDuration] = useState('1_hour')

  async function updatePersonalSharing(mode, duration) {
    setActionError('')
    setActionNotice('')
    setBusyAction('sharing')
    try {
      await requestJson('/api/map-sharing', {
        method: 'POST',
        body: JSON.stringify({ mode, ...(duration ? { duration } : {}) }),
      })
      await onIdentityChanged?.()
      setActionNotice(mode === 'friends'
        ? 'Friends sharing is on.'
        : 'Sharing is off. Nobody can see you on the map.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update map sharing.'))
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

  return (
    <section className="account-panel" aria-label="Profile">
      <header className="account-panel__header">
        <div>
          <p className="account-panel__eyebrow">YOUR PROFILE</p>
          <h2>Profile</h2>
        </div>
        <button
          aria-label="Settings"
          className="account-panel__settings"
          onClick={() => navigate('/settings')}
          type="button"
        >
          ⚙
        </button>
      </header>

      <section className="account-panel__identity" aria-label="Profile details">
        <div className="account-panel__avatar-wrap">
          <button
            aria-label={isUploadingPhoto ? 'Uploading profile photo' : 'Change photo'}
            className="account-panel__avatar-button"
            disabled={isUploadingPhoto}
            onClick={() => photoInputRef.current?.click()}
            type="button"
          >
            <Avatar
              className="identity-avatar"
              name={displayName}
              photoUrl={displayPhoto}
              role={isCreator ? 'creator' : 'student'}
            />
            <span className="account-panel__change-photo">{isUploadingPhoto ? 'Uploading…' : 'Change photo'}</span>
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
        <div className="account-panel__identity-copy">
          <strong>{displayName}</strong>
          <span className="account-panel__username">@{user?.username}</span>
          <span>{isCreator ? 'Digital Creator' : 'Personal profile · Student'}</span>
          {isCreator && user?.creatorProfile?.category && (
            <span>{user.creatorProfile.category}</span>
          )}
          {profileBio && <p>{profileBio}</p>}
        </div>
        <button
          className="account-panel__edit-button"
          onClick={beginProfileEdit}
          type="button"
        >
          Edit profile
        </button>
      </section>

      <button
        aria-describedby={!isCreator ? undefined : 'friends-personal-hint'}
        className="account-panel__friends-row"
        disabled={isCreator}
        onClick={() => navigate('/friends')}
        type="button"
      >
        <span>Friends</span>
        <span aria-hidden="true">›</span>
      </button>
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
            2–40 characters. Plain text; repeated spaces are collapsed.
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
            <div className="creator-tools__heading">
              <div>
                <h3>Available</h3>
                <p>People nearby can find you while this is on.</p>
              </div>
              <button
                aria-checked={user?.creatorProfile?.available === true}
                aria-label="Available"
                className={`profile-switch${user?.creatorProfile?.available ? ' is-on' : ''}`}
                disabled={!user?.emailVerified || busyAction === 'availability'}
                onClick={() => void toggleAvailability()}
                role="switch"
                type="button"
              >
                <span aria-hidden="true" />
              </button>
            </div>
          </section>

          <section className="profile-content-card" aria-label="Portfolio Highlights">
            <h3>Portfolio Highlights</h3>
            {postsError && <p className="creator-tools__error" role="alert">{postsError}</p>}
            {isLoadingPosts ? (
              <p className="profile-card__muted">Loading your posts…</p>
            ) : posts.length > 0 ? (
              <div className="profile-post-grid" aria-label="Portfolio Highlights">
                {posts.map((post) => (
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
                  {!hasHourlyPrice
                    ? 'Set an hourly price in Edit Creator Profile to turn bookings on.'
                    : user.creatorProfile?.acceptBookings
                      ? `Bookings: on (GHC ${user.creatorProfile.hourlyRate}/hr)`
                      : 'Booking requests are turned off.'}
                </p>
              </div>
              <button
                aria-label={!hasHourlyPrice && !user.creatorProfile?.acceptBookings
                  ? 'Set an hourly price before turning booking requests on'
                  : `Turn booking requests ${user.creatorProfile?.acceptBookings ? 'off' : 'on'}`}
                aria-pressed={user.creatorProfile?.acceptBookings === true}
                className={`availability-toggle${user.creatorProfile?.acceptBookings ? ' is-on' : ''}`}
                disabled={!user?.emailVerified || busyAction === 'bookings-setting' ||
                  (!hasHourlyPrice && !user.creatorProfile?.acceptBookings)}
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
              onClick={() => navigate('/creator-setup')}
              type="button"
            >
              Edit Creator Profile
            </button>
          </section>
        </div>
      ) : (
        <>
          <section className="creator-tools__section profile-map-sharing">
            <h3>Map sharing</h3>
            <p role="status">
              {user?.personalSharingMode === 'friends'
                ? user?.emailVerified
                  ? `Friends sharing is on${user?.personalSharingExpiresAt
                    ? ` until ${new Date(user.personalSharingExpiresAt)
                      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                    : ''}. Only accepted friends can see you.`
                  : 'Friends sharing is paused until your email is verified.'
                : 'Ghost: nobody can see you on the map.'}
            </p>
            <div className="profile-map-sharing__row">
              <button
                aria-pressed={user?.personalSharingMode !== 'friends'}
                className={user?.personalSharingMode !== 'friends' ? 'is-active' : ''}
                disabled={busyAction === 'sharing'}
                onClick={() => void updatePersonalSharing('ghost')}
                type="button"
              >Ghost</button>
              <label className="profile-map-sharing__duration">
                <span>Share with friends for</span>
                <select
                  aria-label="Sharing duration"
                  disabled={!user?.emailVerified || busyAction === 'sharing'}
                  onChange={(event) => setSharingDuration(event.currentTarget.value)}
                  value={sharingDuration}
                >
                  <option value="1_hour">1 hour</option>
                  <option value="until_midnight">Until midnight</option>
                  <option value="until_off">Until I turn it off</option>
                </select>
              </label>
              <button
                aria-pressed={user?.personalSharingMode === 'friends'}
                className={user?.personalSharingMode === 'friends' ? 'is-active' : ''}
                disabled={!user?.emailVerified || busyAction === 'sharing'}
                onClick={() => void updatePersonalSharing('friends', sharingDuration)}
                type="button"
              >Friends</button>
            </div>
          </section>

          <section className="profile-content-card" aria-label="My posts">
            <h3>My posts</h3>
            {postsError && <p className="creator-tools__error" role="alert">{postsError}</p>}
            {isLoadingPosts ? (
              <p className="profile-card__muted">Loading your posts…</p>
            ) : posts.length > 0 ? (
              <div className="profile-post-grid" aria-label="My posts">
                {posts.map((post) => (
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
            ) : !postsError && (
              <div className="profile-content-card__empty">
                <p>Share your first post to get started.</p>
                <button className="account-panel__primary" onClick={onCreatePost} type="button">
                  Create a post
                </button>
              </div>
            )}
          </section>

          {!hasCreatorProfile && (
            <section className="become-creator-card">
              <div className="become-creator-card__top">
                <span className="become-creator-card__camera" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 8h3l2-2.5h6L17 8h3v11H4z" />
                    <circle cx="12" cy="13.5" r="3.2" />
                  </svg>
                </span>
                <div>
                  <p className="account-panel__eyebrow">GROW YOUR PRESENCE</p>
                  <h3>{hasLegacyCreatorData ? 'Finish creator setup' : 'Become a Creator'}</h3>
                </div>
              </div>
              <ul>
                <li>Portfolio</li>
                <li>Bookings</li>
                <li>Custom map pin</li>
              </ul>
              <button
                className="account-panel__primary"
                onClick={() => navigate('/creator-setup')}
                type="button"
              >
                {hasLegacyCreatorData ? 'Finish creator setup' : 'Become a Creator'}
              </button>
            </section>
          )}

          <section className="creator-tools__section profile-bookings" aria-labelledby="personal-bookings-title">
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
              </article>
            ))}
            {user?.emailVerified && personalBookingsLoadedIdentity === activeIdentity?.id &&
              !personalBookingsError && bookings.length === 0 && (
                <p className="creator-tools__muted">No bookings yet.</p>
              )}
          </section>
        </>
      )}

      {actionError && <p className="account-panel__error" role="alert">{actionError}</p>}
      {actionNotice && <p className="account-panel__notice" role="status">{actionNotice}</p>}
      {logoutError && <p className="account-panel__error" role="alert">{logoutError}</p>}
      <button
        className="account-panel__logout"
        disabled={isLoggingOut}
        onClick={onLogout}
        type="button"
      >
        {isLoggingOut ? 'Logging out…' : 'Log out'}
      </button>
      {isSwitchSheetOpen && hasCreatorProfile && (
        <SwitchProfileSheet
          activeType={activeIdentity?.type}
          busy={busyAction === 'identity'}
          onClose={handleCloseSwitchSheet}
          onEditCreator={() => {
            setIsSwitchSheetOpen(false)
            navigate('/creator-setup')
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
