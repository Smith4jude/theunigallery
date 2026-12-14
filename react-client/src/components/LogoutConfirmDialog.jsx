import ModalDialog from './ModalDialog.jsx'

// Shared "are you sure?" confirmation for Log out. Focus starts on "No";
// onConfirm should resolve true when logout succeeded (the caller then
// navigates away) and false on failure, which closes the dialog so the
// caller's error message is visible.
export default function LogoutConfirmDialog({ busy = false, onClose, onConfirm }) {
  return (
    <ModalDialog
      busy={busy}
      describedBy="logout-confirm-body"
      labelledBy="logout-confirm-title"
      onClose={onClose}
    >
      <h2 className="modal-dialog__title" id="logout-confirm-title">
        Log out?
      </h2>
      <div className="modal-dialog__body" id="logout-confirm-body">
        <p>
          Do you want to log out? You’ll need to sign in again to use
          TheUniGallery.
        </p>
      </div>
      <div className="modal-dialog__actions">
        <button
          className="modal-dialog__button"
          disabled={busy}
          onClick={onClose}
          type="button"
        >
          No
        </button>
        <button
          className="modal-dialog__button modal-dialog__button--danger"
          disabled={busy}
          onClick={async () => {
            const loggedOut = await onConfirm()
            if (!loggedOut) onClose()
          }}
          type="button"
        >
          {busy ? 'Logging out…' : 'Yes, log out'}
        </button>
      </div>
    </ModalDialog>
  )
}
