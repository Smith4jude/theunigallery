import { useEffect, useRef, useState } from 'react'
import { CURRENCY_SYMBOL } from '../config.js'
import { formatAvailabilityTime } from '../lib/creatorAvailability.js'
import Avatar from './Avatar.jsx'
import BottomSheet from './BottomSheet.jsx'
import './MapPeek.css'

function bandLabel(band) {
  return Number.isFinite(band) ? `Within ${band} m` : 'Distance hidden'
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

  if (!target) return null

  const isCreator = Boolean(target.businessName)
  const displayName = target.businessName || target.name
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
              <span className="map-peek__name">{displayName}</span>
              <span className="map-peek__meta">
                {isCreator ? target.category : 'Friend'} · {band}
              </span>
            </span>
            <span aria-hidden="true" className="map-peek__more">›</span>
          </button>
          <button
            aria-label={`Close ${displayName} preview`}
            className="map-peek__close"
            onClick={onClose}
            type="button"
          >
            <span aria-hidden="true" className="map-peek__close-glyph">×</span>
          </button>
          {!isCreator && (
            <div className="map-peek__actions">
              <button
                aria-label={`Report ${displayName}`}
                className="map-peek__action"
                onClick={onReport}
                type="button"
              >
                Report
              </button>
              <button
                aria-label={`Block ${displayName}`}
                className="map-peek__action map-peek__action--block"
                onClick={onBlock}
                type="button"
              >
                Block
              </button>
            </div>
          )}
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
