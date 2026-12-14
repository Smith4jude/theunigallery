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
  const dragRef = useRef(null)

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

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return undefined
    const applyKeyboardInset = () => {
      const inset = Math.max(
        0,
        Math.round(window.innerHeight - viewport.height - viewport.offsetTop),
      )
      sheetRef.current?.style.setProperty('--keyboard-inset', `${inset}px`)
    }
    applyKeyboardInset()
    viewport.addEventListener('resize', applyKeyboardInset)
    viewport.addEventListener('scroll', applyKeyboardInset)
    return () => {
      viewport.removeEventListener('resize', applyKeyboardInset)
      viewport.removeEventListener('scroll', applyKeyboardInset)
    }
  }, [])

  function handleFocusIn(event) {
    const target = event.target
    if (!target?.matches?.('input, textarea, select')) return
    // Wait for the on-screen keyboard to finish opening, then keep the field
    // visible above it inside the sheet.
    window.setTimeout(() => {
      target.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    }, 260)
  }

  const root = document.querySelector('.map-screen') || document.body

  function handleDragStart(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    dragRef.current = { startY: event.clientY, dy: 0, pointerId: event.pointerId }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    if (sheetRef.current) sheetRef.current.style.transition = 'none'
  }

  function handleDragMove(event) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.dy = Math.max(0, event.clientY - drag.startY)
    if (sheetRef.current) {
      sheetRef.current.style.transform = `translateY(${drag.dy}px)`
    }
  }

  function finishDrag(event) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (sheetRef.current) {
      sheetRef.current.style.transition = ''
      sheetRef.current.style.transform = ''
    }
    if (drag.dy > 72) onCloseRef.current()
  }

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
        onFocusIn={handleFocusIn}
        ref={sheetRef}
        role="dialog"
      >
        <div
          className="bottom-sheet__handle"
          aria-hidden="true"
          onPointerCancel={finishDrag}
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={finishDrag}
        />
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
