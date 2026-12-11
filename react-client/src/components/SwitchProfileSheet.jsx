import Avatar from './Avatar.jsx'
import BottomSheet from './BottomSheet.jsx'
import './SwitchProfileSheet.css'

export default function SwitchProfileSheet({
  user,
  activeType,
  busy,
  personalPostCount,
  onSelect,
  onEditCreator,
  onClose,
}) {
  const personalIdentity = {
    ...user?.personalIdentity,
    name: user?.personalIdentity?.name || user?.spot || user?.username || 'Personal account',
    type: 'personal',
  }
  const creatorIdentity = {
    businessName: user?.creatorProfile?.businessName || 'Creator profile',
    category: user?.creatorProfile?.category,
    photoUrl: user?.creatorProfile?.profilePhotoUrl,
    type: 'creator',
  }

  return (
    <BottomSheet
      className="switch-profile-sheet"
      eyebrow="YOUR IDENTITIES"
      onClose={onClose}
      title="Switch profile"
    >
      <div className="switch-profile-sheet__options">
        <button
          aria-pressed={activeType === 'personal'}
          className={`switch-profile-row${activeType === 'personal' ? ' is-active' : ''}`}
          disabled={busy || activeType === 'personal'}
          onClick={() => onSelect('personal')}
          type="button"
        >
          <Avatar identity={personalIdentity} className="switch-profile-row__avatar" />
          <span className="switch-profile-row__copy">
            <strong>{personalIdentity.name}</strong>
            <span>Personal · {personalPostCount} posts</span>
          </span>
          {activeType === 'personal' && <span className="switch-profile-row__active">Active</span>}
        </button>

        <button
          aria-pressed={activeType === 'creator'}
          className={`switch-profile-row${activeType === 'creator' ? ' is-active' : ''}`}
          disabled={busy || activeType === 'creator' || !user?.emailVerified}
          onClick={() => onSelect('creator')}
          type="button"
        >
          <Avatar
            identity={creatorIdentity}
            className="switch-profile-row__avatar"
            role="creator"
          />
          <span className="switch-profile-row__copy">
            <strong>{creatorIdentity.businessName}</strong>
            <span>Creator · {creatorIdentity.category || 'Category not set'}</span>
          </span>
          {activeType === 'creator' && <span className="switch-profile-row__active">Active</span>}
        </button>

        <button
          className="switch-profile-edit"
          disabled={busy}
          onClick={onEditCreator}
          type="button"
        >Edit creator profile</button>
        <p className="switch-profile-sheet__note">Switching does not log you out.</p>
      </div>
    </BottomSheet>
  )
}
