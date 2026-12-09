import { useState } from 'react'
import Map from './Map.jsx'
import { useAuth } from '../context/useAuth.js'

export default function Home() {
  const { logout } = useAuth()
  const [logoutError, setLogoutError] = useState('')
  const [isLoggingOut, setIsLoggingOut] = useState(false)

  async function handleLogout() {
    setLogoutError('')
    setIsLoggingOut(true)
    try {
      await logout()
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : 'Could not log out.')
    } finally {
      setIsLoggingOut(false)
    }
  }

  return <Map onLogout={handleLogout} logoutError={logoutError} isLoggingOut={isLoggingOut} />
}
