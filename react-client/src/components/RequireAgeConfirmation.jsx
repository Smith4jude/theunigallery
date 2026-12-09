import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'

export default function RequireAgeConfirmation() {
  const { user } = useAuth()
  if (!user?.ageConfirmed) {
    return <Navigate to="/confirm-age" replace />
  }
  return <Outlet />
}
