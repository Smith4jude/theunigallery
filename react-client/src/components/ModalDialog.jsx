import { createPortal } from 'react-dom'
import { useEffect, useRef } from 'react'
import './ModalDialog.css'

// Accessible modal shell: focus moves in on open and returns to the
// previously focused element on close, Escape closes, page scroll locks.
export default function ModalDialog({
  labelledBy,
  describedBy,
  busy = false,
  closing = false,
  onClose,
  children,
  className = '',
}) {
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(busy)

  useEffect(() => {
    onCloseRef.current = onClose
    busyRef.current = busy || closing
  }, [onClose, busy, closing])

  useEffect(() => {
    const previouslyFocused = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const focusable = dialogRef.current?.querySelectorAll(
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    )
    ;(focusable?.[0] || dialogRef.current)?.focus()

    function handleKeyDown(event) {
      if (event.key === 'Escape' && !busyRef.current) {
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = dialogRef.current?.querySelectorAll(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )
      if (!items?.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus()
    }
  }, [])

  return createPortal(
    <div
      className={`modal-dialog__backdrop${closing ? ' modal-dialog__backdrop--closing' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy && !closing) onClose()
      }}
    >
      <section
        aria-describedby={describedBy || undefined}
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={`modal-dialog${className ? ` ${className}` : ''}`}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        {children}
      </section>
    </div>,
    document.body,
  )
}
