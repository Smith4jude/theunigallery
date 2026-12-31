import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import FaceMatchConsentDialog from './FaceMatchConsentDialog.jsx'

describe('FaceMatchConsentDialog', () => {
  it('discloses automatic/background matching on new uploads and no placeholders', () => {
    render(<FaceMatchConsentDialog busy={false} onAgree={vi.fn()} onClose={vi.fn()} />)

    expect(screen.getByText(/matching can run automatically in the background when Digital Creators upload new photos/i)).toBeTruthy()
    expect(screen.getByText(/Google Gemini \(a Google service\) processes/i)).toBeTruthy()
    expect(screen.queryByText(/\[placeholder\]/i)).toBeNull()
    expect(document.body.textContent).not.toContain('[placeholder]')
  })
})
