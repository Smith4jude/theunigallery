import { useEffect, useId, useState } from 'react'
import './SharingControl.css'

const SHARING_DURATIONS = [
  { value: '1_hour', label: '1 hour' },
  { value: '3_hours', label: '3 hours' },
  { value: '8_hours', label: '8 hours' },
]

function formatEndTime(expiresAt) {
  if (!Number.isFinite(expiresAt)) return ''
  return new Date(expiresAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
}

export default function SharingControl({
  mode = 'ghost',
  expiresAt = null,
  emailVerified = false,
  busy = false,
  onStart,
  onStop,
  className = '',
}) {
  const groupName = useId()
  const [duration, setDuration] = useState('1_hour')
  const [nowMs, setNowMs] = useState(null)
  useEffect(() => {
    const kick = window.setTimeout(() => setNowMs(Date.now()), 0)
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => {
      window.clearTimeout(kick)
      window.clearInterval(timer)
    }
  }, [])
  const active = mode === 'friends' && emailVerified &&
    Number.isFinite(expiresAt) && nowMs !== null && expiresAt > nowMs
  const paused = mode === 'friends' && !emailVerified
  const endTime = formatEndTime(expiresAt)
  const statusText = active
    ? `Sharing with friends${endTime ? ` · until ${endTime}` : ''}.`
    : paused
      ? 'Sharing is paused until your email is verified.'
      : 'You are hidden from the Map.'

  return (
    <div className={`sharing-control${active ? ' is-sharing' : ''}${className ? ` ${className}` : ''}`}>
      <p className="sharing-control__status" role="status">{statusText}</p>
      {!active && (
        <fieldset
          className="sharing-control__durations"
          disabled={!emailVerified || busy}
        >
          <legend>Share with friends for</legend>
          <div className="sharing-control__options">
            {SHARING_DURATIONS.map((option) => (
              <label
                className={`sharing-control__option${duration === option.value
                  ? ' is-selected'
                  : ''}`}
                key={option.value}
              >
                <input
                  checked={duration === option.value}
                  name={groupName}
                  onChange={() => setDuration(option.value)}
                  type="radio"
                  value={option.value}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <p className="sharing-control__note">
        Friends see which distance ring you&apos;re in (50, 100 or 200 m),
        never your exact location.
      </p>
      <button
        className="sharing-control__primary"
        disabled={busy || (!active && !emailVerified)}
        onClick={() => {
          if (active) {
            onStop?.()
          } else {
            onStart?.(duration)
          }
        }}
        type="button"
      >
        {active ? 'Stop sharing' : 'Share with friends'}
      </button>
      {paused && (
        <p className="sharing-control__hint">
          Verify your email to share with friends.
        </p>
      )}
    </div>
  )
}
