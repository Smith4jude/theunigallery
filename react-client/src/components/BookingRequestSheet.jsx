import { useState } from 'react'
import { requestJson } from '../lib/api.js'
import { CURRENCY_SYMBOL } from '../config.js'
import BottomSheet from './BottomSheet.jsx'
import './BookingRequestSheet.css'

export default function BookingRequestSheet({ creator, onClose, onCreated }) {
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (!creator.acceptBookings) {
      setError('This Creator is not accepting booking requests right now.')
      return
    }

    const formData = new FormData(event.currentTarget)
    setError('')
    setIsSending(true)
    try {
      await requestJson('/book', {
        method: 'POST',
        body: JSON.stringify({
          creatorId: creator.id,
          date: String(formData.get('date') || ''),
          time: String(formData.get('time') || ''),
          details: String(formData.get('details') || ''),
        }),
      })
      onCreated()
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Could not send this booking request.')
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
        <label>
          Date
          <input name="date" required type="date" />
        </label>
        <label>
          Time
          <input name="time" required type="time" />
        </label>
        <label>
          What do you need?
          <textarea maxLength={1000} minLength={3} name="details" required rows={3} />
        </label>
        {error && <p className="booking-request-form__error" role="alert">{error}</p>}
        <button disabled={isSending || !creator.acceptBookings} type="submit">
          {isSending ? 'SENDING…' : 'SEND REQUEST'}
        </button>
      </form>
    </BottomSheet>
  )
}
