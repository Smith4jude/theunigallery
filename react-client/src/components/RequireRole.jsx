import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'

export default function RequireRole() {
  const { user } = useAuth()
  const hasRole = user?.role === 'client' || user?.role === 'photographer'

  return hasRole ? <Outlet /> : <Navigate to="/who-are-you" replace />
}
