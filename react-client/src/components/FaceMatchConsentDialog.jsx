import ModalDialog from './ModalDialog.jsx'
import { FACE_MATCH_CONSENT_PARAGRAPHS } from '../lib/faceMatchConsentText.js'

export default function FaceMatchConsentDialog({
  busy = false,
  closing = false,
  onAgree,
  onClose,
}) {
  return (
    <ModalDialog
      busy={busy}
      closing={closing}
      describedBy="face-match-consent-body"
      labelledBy="face-match-consent-title"
      onClose={onClose}
    >
      <h2 className="modal-dialog__title" id="face-match-consent-title">
        Turn on Find my photos?
      </h2>
      <div className="modal-dialog__body" id="face-match-consent-body">
        {FACE_MATCH_CONSENT_PARAGRAPHS.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
      <div className="modal-dialog__actions">
        <button
          className="modal-dialog__button"
          disabled={busy || closing}
          onClick={onClose}
          type="button"
        >
          Not now
        </button>
        <button
          className="modal-dialog__button modal-dialog__button--primary"
          disabled={busy || closing}
          onClick={() => onAgree?.()}
          type="button"
        >
          {busy ? 'TURNING ON…' : 'I agree'}
        </button>
      </div>
    </ModalDialog>
  )
}
