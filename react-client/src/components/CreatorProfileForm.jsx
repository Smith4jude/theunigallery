import { useEffect, useRef, useState } from 'react'
import { compressPhotographerPhoto } from '../photographerImageCompression.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import {
  creatorPriceRange,
  formatCreatorPriceMinor,
  validateCreatorBasics,
  validateCreatorPricing,
} from '../lib/creatorWizardValidation.js'
import { CURRENCY_SYMBOL } from '../config.js'

const STEP_TITLES = ['Basics', 'Gear', 'Pricing']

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
    profile?.acceptBookings === true,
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
  const [step, setStep] = useState(0)
  const [fieldErrors, setFieldErrors] = useState({})
  const stepHeadingRef = useRef(null)
  const isFirstStepRender = useRef(true)

  useEffect(() => {
    if (isFirstStepRender.current) {
      isFirstStepRender.current = false
      return
    }
    stepHeadingRef.current?.focus()
  }, [step])

  function clearFieldError(field) {
    setFieldErrors((current) =>
      current[field] ? { ...current, [field]: '' } : current)
  }

  function validateBasicsStep() {
    const errors = validateCreatorBasics({
      hasPhoto: Boolean(profilePhoto || profile?.profilePhotoUrl),
      businessName,
      category,
      bio,
      nameAvailability,
    })
    setFieldErrors(errors)
    return Object.keys(errors).length === 0
  }

  function goToNextStep() {
    if (step === 0 && !validateBasicsStep()) return
    setError('')
    setStep((current) => Math.min(current + 1, STEP_TITLES.length - 1))
  }

  function goToPreviousStep() {
    setError('')
    setStep((current) => Math.max(current - 1, 0))
  }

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
      clearFieldError('photo')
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
    if (step === 0) {
      goToNextStep()
      return
    }
    if (step === 1) {
      goToNextStep()
      return
    }
    setError('')
    if (!validateBasicsStep()) {
      setStep(0)
      setError('Fix the highlighted Basics fields before saving.')
      return
    }
    if (!emailVerified) {
      setError('Verify your email before creating a Creator profile.')
      return
    }
    const pricingError = validateCreatorPricing({ hourlyPrice, category })
    if (pricingError) {
      setError(pricingError)
      return
    }
    const hourlyRateMinor = hourlyPrice.trim() === ''
      ? null
      : Math.round(Number(hourlyPrice) * 100)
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

  const priceRange = creatorPriceRange(category)
  const savedPriceRange = creatorPriceRange(profile?.category || '')
  const savedPriceOutOfRange = Number.isSafeInteger(profile?.hourlyRateMinor) &&
    (profile.hourlyRateMinor < savedPriceRange.minMinor ||
      profile.hourlyRateMinor > savedPriceRange.maxMinor)

  return (
    <form className="creator-form" onSubmit={handleSubmit}>
      <div className="creator-form__intro">
        <h1>{profile ? 'Edit your Creator profile' : 'Become a Creator'}</h1>
        <p>Your Creator identity is separate from your personal profile.</p>
      </div>

      <div
        aria-label={`Step ${step + 1} of 3: ${STEP_TITLES[step]}`}
        aria-valuemax="3"
        aria-valuemin="1"
        aria-valuenow={step + 1}
        className="creator-form__progress"
        role="progressbar"
      >
        <span
          className="creator-form__progress-fill"
          style={{ width: `${((step + 1) / STEP_TITLES.length) * 100}%` }}
        />
      </div>
      <p className="creator-form__step-label">
        Step {step + 1} of 3: {STEP_TITLES[step]}
      </p>
      <h2
        className="creator-form__step-heading"
        ref={stepHeadingRef}
        tabIndex={-1}
      >
        {STEP_TITLES[step]}
      </h2>

      {step === 0 && (
        <>
      <label className="creator-form__photo">
        <span>Creator profile photo <strong aria-hidden="true">*</strong></span>
        {photoPreview
          ? <img src={photoPreview} alt="Creator profile preview" />
          : (
            <span className="creator-form__photo-empty" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 8h3l2-2.5h6L17 8h3v11H4z" />
                <circle cx="12" cy="13.5" r="3.2" />
              </svg>
            </span>
          )}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => void handlePhotoChange(event)}
          aria-label="Choose Creator profile photo"
        />
        <span className="creator-form__help">Choose a clear photo for your Creator profile.</span>
      </label>
      {fieldErrors.photo && (
        <span className="creator-form__field-error" role="alert">{fieldErrors.photo}</span>
      )}

      <label>
        <span>Business name <strong aria-hidden="true">*</strong></span>
        <input
          autoComplete="organization"
          maxLength={60}
          minLength={2}
          onChange={(event) => {
            const value = event.target.value
            clearFieldError('businessName')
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
        {fieldErrors.businessName && (
          <span className="creator-form__field-error" role="alert">{fieldErrors.businessName}</span>
        )}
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
              onClick={() => { setCategory(item); clearFieldError('category') }}
              type="button"
            >
              {item}
            </button>
          ))}
        </div>
        {fieldErrors.category && (
          <span className="creator-form__field-error" role="alert">{fieldErrors.category}</span>
        )}
      </fieldset>

      <label className="creator-form__field">
        <span>Bio <span className="creator-form__optional">Optional</span></span>
        <textarea
          aria-describedby="creator-bio-help"
          maxLength={500}
          onChange={(event) => { setBio(event.target.value); clearFieldError('bio') }}
          rows={3}
          value={bio}
        />
        <span className="creator-form__help" id="creator-bio-help">
          Anything you write here is public. Avoid sharing your home address or exact location.
        </span>
        <span className="creator-form__help">{bio.length}/500 characters.</span>
        {fieldErrors.bio && (
          <span className="creator-form__field-error" role="alert">{fieldErrors.bio}</span>
        )}
      </label>
        </>
      )}

      {step === 1 && (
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
      )}

      {step === 2 && (
        <>
      <label className="creator-form__field">
        <span>Hourly price <span className="creator-form__optional">Optional</span></span>
        <span className="creator-form__price-input">
          <span aria-hidden="true">{CURRENCY_SYMBOL}</span>
          <input
            aria-describedby="creator-price-help creator-price-disclaimer"
            inputMode="decimal"
            max={priceRange.maxMinor / 100}
            min={priceRange.minMinor / 100}
            onChange={(event) => setHourlyPrice(event.target.value)}
            placeholder="Leave empty if not set"
            step="0.01"
            type="number"
            value={hourlyPrice}
          />
          <span aria-hidden="true">/ hour</span>
        </span>
        <span className="creator-form__help" id="creator-price-help">
          Optional. Leave empty if you do not want to show a price.
        </span>
        <span className="creator-form__help" id="creator-price-help">
          Optional. Enter an hourly rate for display; students contact you directly to arrange payment.
        </span>
        {/* The "demo-only" note has been removed — hourly price is now purely display-only; no payment processor is attached in this release. */}
        {savedPriceOutOfRange && (
          <span className="creator-form__warning" role="alert">
            Your saved hourly price is outside the current range for {profile.category}
            ({CURRENCY_SYMBOL}{formatCreatorPriceMinor(savedPriceRange.minMinor)}–{CURRENCY_SYMBOL}{formatCreatorPriceMinor(savedPriceRange.maxMinor)}).
            Your bookings are unaffected, but please choose a price in range, or leave it empty, when you save.
          </span>
        )}
      </label>

      <label className="creator-form__check">
        <input
          type="checkbox"
          checked={acceptBookings}
          onChange={(event) => setAcceptBookings(event.target.checked)}
        />
        <span>Accept booking requests</span>
      </label>
        </>
      )}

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
        {step > 0 && (
          <button
            className="creator-form__secondary"
            type="button"
            onClick={goToPreviousStep}
            disabled={isSaving}
          >
            Back
          </button>
        )}
        {step < STEP_TITLES.length - 1 ? (
          <button
            className="creator-form__submit"
            key="creator-form-next"
            type="button"
            onClick={(event) => {
              // Keep this click from turning into a form submit when React
              // swaps the same button to type="submit" on the Pricing step.
              event.preventDefault()
              goToNextStep()
            }}
            disabled={isPreparingPhoto}
            aria-busy={isPreparingPhoto}
          >
            {isPreparingPhoto ? 'PREPARING PHOTO…' : 'NEXT'}
          </button>
        ) : (
          <button
            className="creator-form__submit"
            key="creator-form-save"
            type="submit"
            disabled={!emailVerified || isPreparingPhoto || isSaving ||
              (!profilePhoto && !profile?.profilePhotoUrl)}
            aria-busy={isSaving || isPreparingPhoto}
          >
            {isPreparingPhoto ? 'PREPARING PHOTO…' : isSaving ? 'SAVING…' : 'SAVE AND CONTINUE'}
          </button>
        )}
      </div>
    </form>
  )
}
