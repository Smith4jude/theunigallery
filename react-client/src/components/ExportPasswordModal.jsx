import { useState, useRef, useEffect } from 'react'
import ModalDialog from '../components/ModalDialog.jsx'
import './ExportPasswordModal.css'

/**
 * Export data modal using the shared ModalDialog component.
 *
 * Features:
 * - Password input with show/hide toggle
 * - Focus management: trapped focus returns to trigger on close
 *   + Escape closes, focus returns to previously focused element
 * - ARIA labels and roles inherited from ModalDialog
 * - Auto-focus the password input when opened
 * - Password cleared from state on close and after successful submit
 * - Never logged to console or sent anywhere except /api/account/export
 */
export default function ExportPasswordModal({
  isOpen,
  onClose,
  onSubmit,
  passwordLoginEnabled,
}) {
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const passwordRef = useRef(null)

  // Clear password state when modal closes
  useEffect(() => {
    if (!isOpen) {
      setPassword('')
    }
  }, [isOpen])

  useEffect(() => {
    if (isOpen && passwordRef.current) {
      passwordRef.current.focus()
    }
  }, [isOpen])

  return (
    <ModalDialog
      labelledBy="export-password-title"
      describedBy="export-password-description"
      onClose={onClose}
    >
      <div className="export-password-modal__inner">
        <h2 id="export-password-title" className="export-password-modal__title">
          Download Account Data
        </h2>
        <p id="export-password-description" className="export-password-modal__description">
          Please enter your password to download your account data.
        </p>

        {passwordLoginEnabled && (
          <div className="export-password-modal__field">
            <label htmlFor="export-password-input" className="export-password-modal__label">
              Password
              <input
                id="export-password-input"
                type={showPassword ? 'text' : 'password'}
                ref={passwordRef}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-describedby={showPassword ? 'export-password-hint' : undefined}
                autocomplete="current-password"
                required
              />
            </label>
            {showPassword && (
              <p id="export-password-hint" className="export-password-modal__hint">
                <span role="button"
                  onClick={() => setShowPassword(false)}
                  className="export-password-modal__toggle"
                >
                  Hide
                </span>
              </p>
            )}
          </div>
        )}

        <div className="export-password-modal__actions">
          <button
            type="button"
            className="export-password-modal__cancel"
            onClick={onClose}
            aria-label="Cancel data download"
          >
            Cancel
          </button>
          <button
            type="button"
            className="export-password-modal__confirm"
            onClick={() => {
              if (password.trim()) {
                onSubmit(password)
                setPassword('')
              }
            }}
            aria-label="Confirm data download"
            disabled={!password.trim()}
          >
            Confirm
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}