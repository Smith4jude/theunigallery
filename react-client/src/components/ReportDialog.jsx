import { useEffect, useRef, useState } from 'react'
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

export default function ReportDialog({ targetType, targetId, onClose }) {
  const reasonRef = useRef(null)
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [sent, setSent] = useState(false)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const previousFocus = document.activeElement
    reasonRef.current?.focus()
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSending) {
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = dialogRef.current?.querySelectorAll(
        'button:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
      )
      if (!focusable?.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      if (previousFocus instanceof HTMLElement) previousFocus.focus()
    }
  }, [isSending])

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

  return (
    <div className="report-dialog__backdrop">
      <section
        aria-labelledby="report-dialog-title"
        aria-modal="true"
        className="report-dialog"
        ref={dialogRef}
        role="dialog"
      >
        <header className="report-dialog__header">
          <div>
            <p>COMMUNITY SAFETY</p>
            <h2 id="report-dialog-title">Report this {targetType}</h2>
          </div>
          {!isSending && (
            <button type="button" aria-label="Close report dialog" onClick={onClose}>×</button>
          )}
        </header>
        {sent ? (
          <div className="report-dialog__success" role="status">
            Thanks, we'll review this.
            <button className="report-dialog__submit" type="button" onClick={onClose}>DONE</button>
          </div>
        ) : (
          <form onSubmit={submitReport}>
            <label htmlFor="report-reason">Reason</label>
            <select
              id="report-reason"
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
            <label htmlFor="report-note">Additional details (optional)</label>
            <textarea
              id="report-note"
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
                className="report-dialog__submit"
                disabled={!reason || isSending}
                type="submit"
                aria-busy={isSending}
              >
                {isSending ? 'SENDING…' : 'SUBMIT REPORT'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
