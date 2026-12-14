import { createPortal } from 'react-dom'
import { useEffect, useId, useRef } from 'react'
import ReportForm from './ReportForm.jsx'
import './ReportDialog.css'

export default function ReportDialog({ targetType, targetId, onClose }) {
  const titleId = useId()
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const previousFocus = document.activeElement
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = dialogRef.current?.querySelectorAll(
        'button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled)',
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
  }, [])

  return createPortal(
    <div className="report-dialog__backdrop">
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="report-dialog"
        ref={dialogRef}
        role="dialog"
      >
        <header className="report-dialog__header">
          <div>
            <p>COMMUNITY SAFETY</p>
            <h2 id={titleId}>Report this {targetType}</h2>
          </div>
          <button type="button" aria-label="Close report dialog" onClick={onClose}>×</button>
        </header>
        <ReportForm
          autoFocus
          onClose={onClose}
          targetId={targetId}
          targetType={targetType}
        />
      </section>
    </div>,
    document.body,
  )
}
