import { useEffect, useState } from 'react'
import { compressPhotographerPhoto } from '../photographerImageCompression.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { CURRENCY_SYMBOL } from '../config.js'

const CATEGORIES = ['Photographer', 'Videographer', 'Event', 'Portrait', 'Landscape']
const GEAR_OPTIONS = [
  'Camera body',
  'Prime lens',
  'Zoom lens',
  'Lighting',
  'Tripod',
  'Drone',
]
export default function CreatorProfileForm({
  profile = null,
  emailVerified,
  onSaved,
  onCancel,
}) {
  const [businessName, setBusinessName] = useState(profile?.businessName || '')
  const [category, setCategory] = useState(
    CATEGORIES.includes(profile?.category) ? profile.category : '',
  )
  const [bio, setBio] = useState(profile?.bio || '')
  const [gear, setGear] = useState(
    Array.isArray(profile?.gear) ? profile.gear : [],
  )
  const [acceptBookings, setAcceptBookings] = useState(
    profile?.acceptBookings === true && profile?.hourlyRateMinor != null,
  )
  const [hourlyPrice, setHourlyPrice] = useState(
    profile?.hourlyRateMinor == null
      ? ''
      : (profile.hourlyRateMinor / 100).toFixed(2),
  )
  const [profilePhoto, setProfilePhoto] = useState('')
  const [photoPreview, setPhotoPreview] = useState(profile?.profilePhotoUrl || '')
  const [error, setError] = useState('')
  const [nameAvailability, setNameAvailability] = useState(
    Array.from((profile?.businessName || '').trim()).length >= 2 ? 'checking' : 'idle',
  )
  const [nameAvailabilityMessage, setNameAvailabilityMessage] = useState('')
  const [isPreparingPhoto, setIsPreparingPhoto] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    const name = businessName.trim()
    if (Array.from(name).length < 2) {
      return undefined
    }

    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const data = await requestJson('/api/creator-profile/name-availability', {
          method: 'POST',
          body: JSON.stringify({ businessName: name }),
        })
        if (!active) return
        if (!data?.ok || typeof data.available !== 'boolean') {
          throw new Error('The business-name check response was invalid.')
        }
        setNameAvailability(data.available ? 'available' : 'taken')
        setNameAvailabilityMessage(data.available
          ? 'Available'
          : 'That business name is already in use.')
      } catch (checkError) {
        if (!active) return
        setNameAvailability('error')
        setNameAvailabilityMessage(getErrorMessage(
          checkError,
          'Could not check this business name right now.',
        ))
      }
    }, 350)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [businessName])

  async function handlePhotoChange(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setError('')
    setIsPreparingPhoto(true)
    try {
      const dataUrl = await compressPhotographerPhoto(file)
      setProfilePhoto(dataUrl)
      setPhotoPreview(dataUrl)
    } catch (photoError) {
      setError(photoError instanceof Error
        ? photoError.message
        : 'Could not prepare that profile photo.')
    } finally {
      setIsPreparingPhoto(false)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (!emailVerified) {
      setError('Verify your email before creating a Creator profile.')
      return
    }
    if (!category) {
      setError('Choose a Creator category to continue.')
      return
    }
    const hourlyRateMinor = hourlyPrice.trim() === ''
      ? null
      : Math.round(Number(hourlyPrice) * 100)
    if (hourlyPrice.trim() !== '' &&
        (!Number.isSafeInteger(hourlyRateMinor) ||
          hourlyRateMinor < 1 ||
          hourlyRateMinor > 500_000 ||
          !/^\d+(?:\.\d{1,2})?$/.test(hourlyPrice.trim()))) {
      setError('Enter an hourly price with up to two decimal places.')
      return
    }
    if (acceptBookings && hourlyRateMinor === null) {
      setError('Set an hourly price before accepting bookings.')
      return
    }
    setIsSaving(true)
    try {
      const data = await requestJson('/api/creator-profile', {
        method: 'POST',
        body: JSON.stringify({
          businessName: businessName.trim(),
          category,
          bio: bio.trim(),
          gear,
          hourlyRateMinor,
          acceptBookings,
          ...(profilePhoto ? { profilePhoto } : {}),
        }),
      })
      if (!data?.ok || !data.creator?.id) {
        throw new Error('The server returned an invalid Creator profile.')
      }
      onSaved?.(data)
    } catch (saveError) {
      if (saveError?.status === 409 &&
          /business name|already in use/i.test(saveError.message)) {
        setError('That business name is already in use. Try another name.')
      } else {
        setError(getErrorMessage(saveError, 'Could not save your Creator profile.'))
      }
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <form className="creator-form" onSubmit={handleSubmit}>
      <div className="creator-form__intro">
        <p className="creator-form__eyebrow">CREATOR PROFILE</p>
        <h1>{profile ? 'Edit your Creator profile' : 'Become a Creator'}</h1>
        <p>Your Creator identity is separate from your personal profile.</p>
      </div>

      <label className="creator-form__photo">
        <span>Creator profile photo <strong aria-hidden="true">*</strong></span>
        {photoPreview
          ? <img src={photoPreview} alt="Creator profile preview" />
          : <span className="creator-form__photo-empty" aria-hidden="true">📷</span>}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => void handlePhotoChange(event)}
          aria-label="Choose Creator profile photo"
        />
        <span className="creator-form__help">Choose a clear photo for your Creator profile.</span>
      </label>

      <label>
        <span>Business name <strong aria-hidden="true">*</strong></span>
        <input
          autoComplete="organization"
          maxLength={60}
          minLength={2}
          onChange={(event) => {
            const value = event.target.value
            setBusinessName(value)
            setNameAvailability(
              Array.from(value.trim()).length >= 2 ? 'checking' : 'idle',
            )
            setNameAvailabilityMessage('')
          }}
          required
          value={businessName}
        />
        <span
          className={`creator-form__availability creator-form__availability--${nameAvailability}`}
          role="status"
          aria-live="polite"
        >
          {nameAvailabilityMessage || (nameAvailability === 'checking'
            ? 'Checking availability…'
            : 'Your name is checked as you type.')}
        </span>
        <span className="creator-form__help">2–60 characters; must be unique.</span>
      </label>

      <fieldset className="creator-form__option-group">
        <legend>Category <strong aria-hidden="true">*</strong></legend>
        <div
          className="creator-form__chips"
          role="group"
          aria-label="Creator category"
        >
          {CATEGORIES.map((item) => (
            <button
              aria-pressed={category === item}
              className={`creator-form__chip${category === item ? ' is-selected' : ''}`}
              key={item}
              onClick={() => setCategory(item)}
              type="button"
            >
              {item}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="creator-form__field">
        <span>Bio <span className="creator-form__optional">Optional</span></span>
        <textarea
          aria-describedby="creator-bio-help"
          maxLength={500}
          onChange={(event) => setBio(event.target.value)}
          rows={3}
          value={bio}
        />
        <span className="creator-form__help" id="creator-bio-help">
          Anything you write here is public. Avoid sharing your home address or exact location.
        </span>
        <span className="creator-form__help">{bio.length}/500 characters.</span>
      </label>

      <fieldset className="creator-form__option-group">
        <legend>My Gear <span className="creator-form__optional">Optional</span></legend>
        <div className="creator-form__gear-grid">
          {GEAR_OPTIONS.map((item) => (
            <label className="creator-form__check" key={item}>
              <input
                type="checkbox"
                checked={gear.includes(item)}
                onChange={(event) => setGear((current) => event.target.checked
                  ? [...current, item]
                  : current.filter((value) => value !== item))}
              />
              <span>{item}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="creator-form__field">
        <span>Hourly price <span className="creator-form__optional">Optional</span></span>
        <span className="creator-form__price-input">
          <span aria-hidden="true">{CURRENCY_SYMBOL}</span>
          <input
            aria-describedby="creator-price-help"
            inputMode="decimal"
            max="5000"
            min="0.01"
            onChange={(event) => {
              const value = event.target.value
              setHourlyPrice(value)
              if (!value.trim()) setAcceptBookings(false)
            }}
            placeholder="Leave empty if not set"
            step="0.01"
            type="number"
            value={hourlyPrice}
          />
          <span aria-hidden="true">/ hour</span>
        </span>
        <span className="creator-form__help" id="creator-price-help">
          A price is required before you can turn bookings on.
        </span>
      </label>

      <label className="creator-form__check">
        <input
          type="checkbox"
          checked={acceptBookings}
          disabled={hourlyPrice.trim() === ''}
          onChange={(event) => setAcceptBookings(event.target.checked)}
        />
        <span>
          Accept booking requests
          {hourlyPrice.trim() === '' && (
            <small className="creator-form__help">Set an hourly price first.</small>
          )}
        </span>
      </label>

      {!emailVerified && (
        <p className="creator-form__warning" role="status">
          Verify your email before saving or accepting bookings.
        </p>
      )}
      {error && <p className="creator-form__error" role="alert">{error}</p>}

      <div className="creator-form__actions">
        {onCancel && (
          <button
            className="creator-form__secondary"
            type="button"
            onClick={onCancel}
            disabled={isSaving}
          >
            Cancel
          </button>
        )}
        <button
          className="creator-form__submit"
          type="submit"
          disabled={!emailVerified || isPreparingPhoto || isSaving ||
            (!profilePhoto && !profile?.profilePhotoUrl)}
          aria-busy={isSaving || isPreparingPhoto}
        >
          {isPreparingPhoto ? 'PREPARING PHOTO…' : isSaving ? 'SAVING…' : 'SAVE AND CONTINUE'}
        </button>
      </div>
    </form>
  )
}
