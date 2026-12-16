import { useState } from 'react'
import { requestJson, getErrorMessage } from '../lib/api.js'
import { CURRENCY_SYMBOL } from '../config.js'
import { useOverlayBackHandler } from '../lib/useOverlayBackHandler.js'
import BottomSheet from './BottomSheet.jsx'
import './BookingRequestSheet.css'

const SHOOT_TYPES = ['Portrait', 'Event', 'Product', 'Campus']
const TIMINGS = ['Today', 'This week', 'Flexible']

function timingToSchedule(timing) {
  const now = new Date()
  const target = new Date(now)
  if (timing === 'This week') target.setDate(target.getDate() + 3)
  if (timing === 'Flexible') target.setDate(target.getDate() + 7)
  const date = target.toISOString().slice(0, 10)
  const time = timing === 'Today'
    ? `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    : '10:00'
  return { date, time }
}

export default function BookingRequestSheet({ creator, onClose, onCreated }) {
  const [shootType, setShootType] = useState('Portrait')
  const [timing, setTiming] = useState('Flexible')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)

  useOverlayBackHandler(true, onClose)

  async function submit(event) {
    event.preventDefault()
    if (!creator.acceptBookings) {
      setError('This Creator is not accepting booking requests right now.')
      return
    }

    setError('')
    setIsSending(true)
    try {
      const { date, time } = timingToSchedule(timing)
      await requestJson('/book', {
        method: 'POST',
        body: JSON.stringify({
          creatorId: creator.id,
          date,
          time,
          details: `${shootType} shoot${note.trim() ? `: ${note.trim()}` : ''}`,
        }),
      })
      onCreated()
    } catch (requestError) {
      setError(getErrorMessage(requestError, 'Could not send this booking request.'))
    } finally {
      setIsSending(false)
    }
  }

  return (
    <BottomSheet
      className="booking-request-sheet"
      eyebrow="CREATOR BOOKING"
      onClose={onClose}
      title={`Book ${creator.businessName}`}
    >
      <form className="booking-request-form" onSubmit={(event) => void submit(event)}>
        {creator.hourlyRate && (
          <p className="booking-request-form__rate">
            {CURRENCY_SYMBOL} {creator.hourlyRate}/hr
          </p>
        )}
        {!creator.acceptBookings && (
          <p className="booking-request-form__closed">
            This Creator is not accepting booking requests right now.
          </p>
        )}
        <fieldset className="booking-request-form__chips">
          <legend>Shoot type</legend>
          <div role="group" aria-label="Shoot type">
            {SHOOT_TYPES.map((type) => (
              <button
                aria-pressed={shootType === type}
                className={shootType === type ? 'is-active' : ''}
                key={type}
                onClick={() => setShootType(type)}
                type="button"
              >
                {type}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="booking-request-form__chips">
          <legend>Preferred timing</legend>
          <div role="group" aria-label="Preferred timing">
            {TIMINGS.map((option) => (
              <button
                aria-pressed={timing === option}
                className={timing === option ? 'is-active' : ''}
                key={option}
                onClick={() => setTiming(option)}
                type="button"
              >
                {option}
              </button>
            ))}
          </div>
        </fieldset>
        <label>
          Note (optional)
          <textarea
            maxLength={1000}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Add a short note for the photographer…"
            rows={3}
            value={note}
          />
        </label>
        {error && <p className="booking-request-form__error" role="alert">{error}</p>}
        <button disabled={isSending || !creator.acceptBookings} type="submit">
          {isSending ? 'Sending…' : 'Send request'}
        </button>
      </form>
    </BottomSheet>
  )
}
