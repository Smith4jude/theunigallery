import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'

export default function RequirePrivacyAcceptance() {
  const { user } = useAuth()
  const location = useLocation()
  const canConfirmAgeFirst = location.pathname === '/confirm-age' &&
    user?.ageConfirmed !== true

  if (user?.needsPrivacyAcceptance && !canConfirmAgeFirst) {
    return <Navigate to="/accept-privacy" replace />
  }
  return <Outlet />
}
