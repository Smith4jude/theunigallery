import { useEffect, useRef, useState } from 'react'
import { CURRENCY_SYMBOL } from '../config.js'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { formatAvailabilityTime } from '../lib/creatorAvailability.js'
import Avatar from './Avatar.jsx'
import BottomSheet from './BottomSheet.jsx'
import './MapPeek.css'

const VISIBLE_RADAR_BANDS = new Set([50, 100, 200])

function bandLabel(band) {
  return VISIBLE_RADAR_BANDS.has(band) ? `Within ${band} m` : 'Distance hidden'
}

export default function MapPeek({
  target,
  onClose,
  onBook,
  onBlock,
  onMessage,
  onReport,
}) {
  const [expanded, setExpanded] = useState(false)
  const [savedCreator, setSavedCreator] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const peekRef = useRef(null)
  const wasExpandedRef = useRef(false)

  useEffect(() => {
    peekRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (expanded) {
      wasExpandedRef.current = true
      return
    }
    if (wasExpandedRef.current) {
      wasExpandedRef.current = false
      peekRef.current?.focus({ preventScroll: true })
    }
  }, [expanded])

  useEffect(() => {
    if (!target?.businessName || !target?.id) return undefined
    let active = true
    requestJson('/api/saved-creators')
      .then((data) => {
        if (active) {
          setSavedCreator(
            (Array.isArray(data.creators) ? data.creators : [])
              .some((creator) => creator.creatorIdentityId === target.id),
          )
        }
      })
      .catch(() => {})
    return () => { active = false }
  }, [target?.businessName, target?.id])

  async function toggleSavedCreator() {
    if (!target?.id) return
    const nextSaved = !savedCreator
    setSaveError('')
    setSaveBusy(true)
    setSavedCreator(nextSaved)
    try {
      await requestJson(nextSaved ? '/api/saved-creators' : '/api/saved-creators/remove', {
        method: 'POST',
        body: JSON.stringify({ creatorIdentityId: target.id }),
      })
    } catch (saveCallError) {
      setSavedCreator(!nextSaved)
      setSaveError(getErrorMessage(saveCallError, 'Could not update saved photographers.'))
    } finally {
      setSaveBusy(false)
    }
  }

  if (!target) return null

  const isCreator = Boolean(target.businessName)
  const displayName = target.businessName || target.name
  const usernameDisplay = target.username ? `@${target.username}` : ''
  const price = isCreator &&
    Number.isFinite(target.hourlyRate) &&
    target.hourlyRate > 0
    ? target.hourlyRate
    : null
  const bookable = isCreator && target.acceptBookings === true
  const availability = isCreator && Number.isFinite(target.availableUntil)
    ? formatAvailabilityTime(target.availableUntil)
    : ''
  const band = bandLabel(target.distance)

  return (
    <>
      {!expanded && (
        <section
          aria-label={`${displayName} preview`}
          className="map-peek"
          ref={peekRef}
          tabIndex={-1}
        >
          <button
            aria-expanded={expanded}
            aria-haspopup="dialog"
            className="map-peek__open"
            onClick={() => setExpanded(true)}
            type="button"
          >
            <span className="map-peek__avatar" aria-hidden="true">
              <Avatar
                className="map-peek__photo"
                identity={target}
                name={displayName}
                role={isCreator ? 'creator' : 'student'}
              />
            </span>
            <span className="map-peek__identity">
              <span className="map-peek__name-row">
                <span className="map-peek__name">{displayName} {usernameDisplay}</span>
                <span className="map-peek__role">
                  {isCreator ? 'Creator' : 'Friend'}
                </span>
              </span>
              <span className="map-peek__meta">
                {isCreator && target.category ? `${target.category} · ${band}` : band}
              </span>
            </span>
          </button>
          {!isCreator ? (
            <button
              aria-label={`Message ${displayName}`}
              className="map-peek__quick"
              onClick={() => onMessage?.()}
              type="button"
            >
              <svg
                aria-hidden="true"
                fill="none"
                height="20"
                viewBox="0 0 24 24"
                width="20"
              >
                <path
                  d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l-2 2v-6a7.5 7.5 0 1 1 17-3.5Z"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.8"
                />
              </svg>
            </button>
          ) : bookable ? (
            <button
              aria-label={`Book ${displayName}`}
              className="map-peek__quick map-peek__quick--book"
              onClick={() => onBook?.()}
              type="button"
            >
              Book
            </button>
          ) : null}
          <button
            aria-label={`Close ${displayName} preview`}
            className="map-peek__close"
            onClick={onClose}
            type="button"
          >
            <span aria-hidden="true" className="map-peek__close-glyph">×</span>
          </button>
        </section>
      )}

      {expanded && (
        <BottomSheet
          className="map-peek-sheet"
          eyebrow={isCreator ? 'CREATOR' : 'FRIEND'}
          onClose={() => setExpanded(false)}
          title={displayName}
        >
          <div className="map-peek-sheet__body">
            <p className="map-peek-sheet__band">{band}</p>
            {saveError && (
              <p className="map-peek-sheet__error" role="alert">{saveError}</p>
            )}
            {isCreator && target.category && (
              <p className="map-peek-sheet__category">{target.category}</p>
            )}
            {availability && (
              <p className="map-peek-sheet__availability">
                Available until {availability}
              </p>
            )}
            {price && (
              <p className="map-peek-sheet__price">
                {CURRENCY_SYMBOL}{price}/hr
              </p>
            )}
            <div className="map-peek-sheet__actions">
              {isCreator && (
                <button
                  aria-pressed={savedCreator}
                  className={savedCreator
                    ? 'map-peek-sheet__quiet'
                    : 'map-peek-sheet__primary'}
                  disabled={saveBusy}
                  onClick={() => void toggleSavedCreator()}
                  type="button"
                >
                  {saveBusy ? 'Saving…' : savedCreator ? 'Saved' : 'Save photographer'}
                </button>
              )}
              {bookable && (
                <button
                  className="map-peek-sheet__primary"
                  onClick={() => {
                    setExpanded(false)
                    onBook?.()
                  }}
                  type="button"
                >
                  Book
                </button>
              )}
              {!isCreator && (
                <button
                  className="map-peek-sheet__primary"
                  onClick={() => {
                    setExpanded(false)
                    onMessage?.()
                  }}
                  type="button"
                >
                  Message
                </button>
              )}
              <button
                className="map-peek-sheet__quiet"
                onClick={() => {
                  setExpanded(false)
                  onReport?.()
                }}
                type="button"
              >
                Report
              </button>
              {!isCreator && (
                <button
                  className="map-peek-sheet__quiet map-peek-sheet__danger"
                  onClick={() => {
                    setExpanded(false)
                    onBlock?.()
                  }}
                  type="button"
                >
                  Block
                </button>
              )}
            </div>
          </div>
        </BottomSheet>
      )}
    </>
  )
}
