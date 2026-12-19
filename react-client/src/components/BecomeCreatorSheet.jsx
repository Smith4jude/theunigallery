import BottomSheet from './BottomSheet.jsx'
import './BecomeCreatorSheet.css'

const BENEFITS = [
  [
    'Portfolio',
    'Show your best work as highlights on your Creator profile.',
  ],
  [
    'Bookings',
    'Students nearby can send you booking requests and you set your own prices.',
  ],
  [
    'Custom map pin',
    'Appear to nearby students when you choose to be available on the map.',
  ],
]

export default function BecomeCreatorSheet({
  hasLegacyCreatorData = false,
  onClose,
  onContinue,
}) {
  return (
    <BottomSheet
      className="become-creator-sheet"
      eyebrow="GROW YOUR PRESENCE"
      onClose={onClose}
      title={hasLegacyCreatorData ? 'Finish creator setup' : 'Become a Creator'}
    >
      <div className="become-creator-sheet__body">
        <p className="become-creator-sheet__intro">
          {hasLegacyCreatorData
            ? 'You started setting up a Creator profile. Finish it to start using it — your personal profile stays as it is.'
            : 'Keep your personal profile, and add a Creator profile for your photography work. You will set up your business details in the next step.'}
        </p>
        <div className="become-creator-sheet__benefits">
          {BENEFITS.map(([title, detail]) => (
            <div className="become-creator-sheet__benefit" key={title}>
              <span className="become-creator-sheet__benefit-icon" aria-hidden="true">
                ✓
              </span>
              <span className="become-creator-sheet__benefit-copy">
                <strong>{title}</strong>
                <span>{detail}</span>
              </span>
            </div>
          ))}
        </div>
        <p className="become-creator-sheet__note">
          Creators set hourly prices for their gallery photos (GH₵50–GH₵2,000 per category).
          Payment is arranged directly between you and the creator.
          TheUniGallery does not process real payments — unlocks are recorded demo-only.
          Switching profiles does not log you out.
        </p>
        <button
          className="become-creator-sheet__cta"
          onClick={onContinue}
          type="button"
        >
          {hasLegacyCreatorData ? 'Finish creator setup' : 'Continue to setup'}
        </button>
        <button
          className="become-creator-sheet__cancel"
          onClick={onClose}
          type="button"
        >
          Not now
        </button>
      </div>
    </BottomSheet>
  )
}
