import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'

export default function RequireAuth() {
  const { user, loading } = useAuth()

  if (loading) return <main className="uni-screen"><p className="status-text">Loading...</p></main>
  return user ? <Outlet /> : <Navigate to="/login" replace />
}
