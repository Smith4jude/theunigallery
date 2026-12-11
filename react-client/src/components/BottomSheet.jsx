import { createPortal } from 'react-dom'
import { useEffect, useId, useRef } from 'react'
import './BottomSheet.css'

export default function BottomSheet({
  title,
  eyebrow,
  onClose,
  children,
  className = '',
}) {
  const titleId = useId()
  const sheetRef = useRef(null)
  const closeRef = useRef(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const previouslyFocused = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const focusable = Array.from(
        sheetRef.current?.querySelectorAll(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]',
        ) || [],
      )
      if (focusable.length === 0) return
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
      document.body.style.overflow = previousOverflow
      if (previouslyFocused instanceof HTMLElement) {
        previouslyFocused.focus()
      }
    }
  }, [])

  const root = document.querySelector('.map-screen') || document.body

  return createPortal((
    <div
      className="bottom-sheet-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className={`bottom-sheet ${className}`.trim()}
        ref={sheetRef}
        role="dialog"
      >
        <div className="bottom-sheet__handle" aria-hidden="true" />
        <header className="bottom-sheet__header">
          <div>
            {eyebrow && <p className="bottom-sheet__eyebrow">{eyebrow}</p>}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button
            aria-label={`Close ${title.toLowerCase()}`}
            className="bottom-sheet__close"
            onClick={() => onCloseRef.current()}
            ref={closeRef}
            type="button"
          >
            ×
          </button>
        </header>
        <div className="bottom-sheet__content">{children}</div>
      </section>
    </div>
  ), root)
}
