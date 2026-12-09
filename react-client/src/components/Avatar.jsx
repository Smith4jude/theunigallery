import { useState } from 'react'
import './Avatar.css'

function getInitials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (words.length > 1) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase()
  }
  return words[0]?.slice(0, 2).toUpperCase() || 'U'
}

export default function Avatar({
  identity,
  name = identity?.businessName || identity?.name || identity?.username || 'Gallery member',
  photoUrl = identity?.photoUrl,
  className = '',
  role = identity?.businessName || identity?.type === 'creator' ? 'creator' : 'student',
}) {
  const [failedSource, setFailedSource] = useState('')
  const classes = `user-avatar user-avatar--${role} ${className}`.trim()

  if (photoUrl && photoUrl !== failedSource) {
    return (
      <img
        className={classes}
        src={photoUrl}
        alt=""
        onError={() => setFailedSource(photoUrl)}
      />
    )
  }

  return (
    <span className={`${classes} user-avatar--fallback`} aria-hidden="true">
      {getInitials(name)}
    </span>
  )
}
