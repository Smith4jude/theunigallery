import { useEffect, useId, useRef, useState } from 'react'
import { getErrorMessage, requestJson } from '../lib/api.js'
import './ReportDialog.css'

const reasons = [
  'harassment',
  'impersonation',
  'unsafe meeting',
  'inappropriate content',
  'spam',
  'other',
]

export default function ReportForm({
  targetType,
  targetId,
  onClose,
  autoFocus = false,
}) {
  const reasonId = useId()
  const noteId = useId()
  const reasonRef = useRef(null)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [sent, setSent] = useState(false)

  useEffect(() => {
    if (autoFocus) reasonRef.current?.focus()
  }, [autoFocus])

  async function submitReport(event) {
    event.preventDefault()
    if (!reason || isSending) return
    setError('')
    setIsSending(true)
    try {
      const result = await requestJson('/api/reports', {
        method: 'POST',
        body: JSON.stringify({ targetType, targetId, reason, note: note.trim() }),
      })
      if (result?.message !== "Thanks, we'll review this") {
        throw new Error('The report response was invalid.')
      }
      setSent(true)
    } catch (requestError) {
      setError(getErrorMessage(requestError, 'Could not send this report.'))
    } finally {
      setIsSending(false)
    }
  }

  if (sent) {
    return (
      <div className="report-dialog__success" role="status">
        Thanks, we&apos;ll review this.
        <button
          className="report-dialog__submit"
          onClick={onClose}
          type="button"
        >
          DONE
        </button>
      </div>
    )
  }

  return (
    <form className="report-form" onSubmit={submitReport}>
      <label htmlFor={reasonId}>Reason</label>
      <select
        id={reasonId}
        onChange={(event) => setReason(event.target.value)}
        ref={reasonRef}
        required
        value={reason}
      >
        <option value="">Choose a reason</option>
        {reasons.map((item) => (
          <option key={item} value={item}>{item}</option>
        ))}
      </select>
      {reason === 'unsafe meeting' && (
        <p className="report-dialog__safety" role="note">
          If you are in immediate danger, contact local emergency services.
        </p>
      )}
      <label htmlFor={noteId}>Additional details (optional)</label>
      <textarea
        id={noteId}
        maxLength={500}
        onChange={(event) => setNote(event.target.value)}
        rows={4}
        value={note}
      />
      <span className="report-dialog__count">{note.length}/500</span>
      {error && <p className="report-dialog__error" role="alert">{error}</p>}
      <div className="report-dialog__actions">
        <button
          className="report-dialog__cancel"
          disabled={isSending}
          onClick={onClose}
          type="button"
        >
          CANCEL
        </button>
        <button
          aria-busy={isSending}
          className="report-dialog__submit"
          disabled={!reason || isSending}
          type="submit"
        >
          {isSending ? 'SENDING…' : 'SUBMIT REPORT'}
        </button>
      </div>
    </form>
  )
}
