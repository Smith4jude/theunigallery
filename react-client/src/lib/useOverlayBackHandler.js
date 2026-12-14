import { useEffect, useRef } from 'react'

// Makes the hardware/browser Back button dismiss the topmost open overlay
// instead of navigating away. All overlays share one dummy history entry
// per session: the first overlay to activate pushes it, Back pops it and
// closes the top overlay, and when the last overlay closes via UI the
// dummy entry is removed again. Swapping one overlay for another (menu
// drawer -> sub-sheet) reuses the live session, so no entry is popped.
// In the Capacitor WebView Back traverses history the same way;
// @capacitor/app is not installed, so no plugin listener is used.
const overlayStack = []
let overlaySession = 0
let sessionLive = false
let sessionPopped = false
let sessionPopHandler = null
let sessionEndTimer = null

export function useOverlayBackHandler(active, onClose) {
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!active) return undefined

    const entry = { onCloseRef }
    overlayStack.push(entry)

    if (sessionEndTimer) {
      window.clearTimeout(sessionEndTimer)
      sessionEndTimer = null
    }

    if (!sessionLive) {
      sessionLive = true
      sessionPopped = false
      overlaySession += 1
      entry.session = overlaySession
      window.history.pushState({ overlaySheet: overlaySession }, '')

      sessionPopHandler = () => {
        sessionPopped = true
        const top = overlayStack[overlayStack.length - 1]
        top?.onCloseRef.current()
      }
      window.addEventListener('popstate', sessionPopHandler)
    } else {
      entry.session = overlaySession
    }

    return () => {
      const index = overlayStack.indexOf(entry)
      if (index !== -1) overlayStack.splice(index, 1)

      if (overlayStack.length === 0) {
        const session = entry.session
        // Defer: a follow-up overlay (sub-sheet) may activate in the same
        // commit, in which case the shared entry must stay.
        sessionEndTimer = window.setTimeout(() => {
          sessionEndTimer = null
          if (overlayStack.length > 0) return
          if (sessionPopHandler) {
            window.removeEventListener('popstate', sessionPopHandler)
            sessionPopHandler = null
          }
          const wasLive = sessionLive
          sessionLive = false
          if (
            wasLive &&
            !sessionPopped &&
            window.history.state?.overlaySheet === session
          ) {
            window.history.back()
          }
        }, 50)
      }
    }
  }, [active])
}
