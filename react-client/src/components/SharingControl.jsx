import { useEffect, useState } from 'react'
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

  return (
    <div className={`sharing-control${className ? ` ${className}` : ''}`}>
      {active ? (
        <div className="sharing-control__status" role="status">
          <p>
            You&apos;re visible to friends
            {endTime ? ` until ${endTime}.` : '.'}
          </p>
          <button
            disabled={busy}
            onClick={() => onStop?.()}
            type="button"
          >Hidden</button>
        </div>
      ) : (
        <>
          <p className="sharing-control__note" role="status">
            {paused
              ? 'Friends sharing is paused until your email is verified.'
              : 'You are hidden from the Map.'}
          </p>
          <div className="sharing-control__row">
            <label className="sharing-control__duration">
              <span>Share with friends for</span>
              <select
                aria-label="Sharing duration"
                disabled={!emailVerified || busy}
                onChange={(event) => setDuration(event.currentTarget.value)}
                value={duration}
              >
                {SHARING_DURATIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <button
              disabled={!emailVerified || busy}
              onClick={() => onStart?.(duration)}
              type="button"
            >Share</button>
            {mode === 'friends' && (
              <button
                disabled={busy}
                onClick={() => onStop?.()}
                type="button"
              >Hidden</button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
