import { useState } from 'react'
import { formatAvailabilityTime } from '../lib/creatorAvailability.js'
import './CreatorAvailabilityControls.css'

const durations = [
  { value: '1_hour', label: '1 hour' },
  { value: '3_hours', label: '3 hours' },
  { value: '8_hours', label: '8 hours' },
]

export default function CreatorAvailabilityControls({
  available,
  availableUntil,
  busy = false,
  emailVerified = false,
  onExtend,
  onHide,
  onStart,
}) {
  const [duration, setDuration] = useState('1_hour')
  const availableUntilText = formatAvailabilityTime(availableUntil)
  const isAvailable = available === true && Boolean(availableUntilText)

  return (
    <section aria-label="Creator availability" className="creator-availability-control">
      <div className="creator-availability-control__status" role="status">
        <strong>
          {isAvailable
            ? `Available until ${availableUntilText}`
            : 'Hidden from the Map'}
        </strong>
        <span>
          {isAvailable
            ? "You're visible to everyone as a creator."
            : 'Choose a duration to appear on the Map as a creator.'}
        </span>
      </div>
      <label className="creator-availability-control__duration">
        <span>{isAvailable ? 'Extend by' : 'Available for'}</span>
        <select
          aria-label={isAvailable ? 'Availability extension duration' : 'Availability duration'}
          disabled={!emailVerified || busy}
          onChange={(event) => setDuration(event.target.value)}
          value={duration}
        >
          {durations.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      {!emailVerified && (
        <p className="creator-availability-control__muted">Verify your email to change availability.</p>
      )}
      <div className="creator-availability-control__actions">
        <button
          className="creator-availability-control__primary"
          disabled={!emailVerified || busy}
          onClick={() => void (isAvailable ? onExtend?.(duration) : onStart?.(duration))}
          type="button"
        >
          {busy ? 'Saving…' : isAvailable ? 'Extend' : 'Available'}
        </button>
        {isAvailable && (
          <button
            className="creator-availability-control__secondary"
            disabled={busy}
            onClick={() => void onHide?.()}
            type="button"
          >
            Hide
          </button>
        )}
      </div>
    </section>
  )
}
