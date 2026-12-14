import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useOverlayBackHandler } from './useOverlayBackHandler.js'

function Harness({ onCloseA, onCloseB }) {
  const [active, setActive] = useState('a')
  useOverlayBackHandler(active === 'a', onCloseA)
  useOverlayBackHandler(active === 'b', onCloseB)
  return (
    <div>
      {active === 'a' && <p>Sheet A</p>}
      {active === 'b' && <p>Sheet B</p>}
      <button onClick={() => setActive('b')} type="button">
        Swap to B
      </button>
      <button onClick={() => setActive('none')} type="button">
        Close all
      </button>
    </div>
  )
}

afterEach(() => {
  cleanup()
})

describe('useOverlayBackHandler', () => {
  it('keeps one shared session when swapping overlays, then Back closes the top one', async () => {
    const onCloseA = vi.fn()
    const onCloseB = vi.fn()
    render(<Harness onCloseA={onCloseA} onCloseB={onCloseB} />)
    expect(screen.getByText('Sheet A')).toBeTruthy()
    const sessionAfterA = window.history.state?.overlaySheet
    expect(typeof sessionAfterA).toBe('number')

    fireEvent.click(screen.getByRole('button', { name: 'Swap to B' }))
    expect(await screen.findByText('Sheet B')).toBeTruthy()

    // Give the deferred cleanup a chance to (incorrectly) pop the entry.
    await new Promise((resolve) => { setTimeout(resolve, 90) })
    expect(screen.getByText('Sheet B')).toBeTruthy()
    expect(onCloseB).not.toHaveBeenCalled()
    expect(window.history.state?.overlaySheet).toBe(sessionAfterA)

    window.dispatchEvent(new window.PopStateEvent('popstate'))
    await waitFor(() => {
      expect(onCloseB).toHaveBeenCalledTimes(1)
    })
    expect(onCloseA).not.toHaveBeenCalled()
  })

  it('Back closes the only open overlay', async () => {
    const onCloseA = vi.fn()
    const onCloseB = vi.fn()
    render(<Harness onCloseA={onCloseA} onCloseB={onCloseB} />)

    window.dispatchEvent(new window.PopStateEvent('popstate'))

    await waitFor(() => {
      expect(onCloseA).toHaveBeenCalledTimes(1)
    })
    expect(onCloseB).not.toHaveBeenCalled()
  })
})
