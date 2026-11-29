import { useState } from 'react'
import Brand from '../components/Brand.jsx'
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

  return (
    <main className="uni-screen uni-home">
      <section className="glass-card">
        <Brand compact />
        <h1>Welcome to TheUniGallery</h1>
        <p>Next build step will add the social experience.</p>
        <p className="uni-home__error" role="alert">{logoutError}</p>
        <button className="pill-button uni-home__logout" type="button" onClick={handleLogout} disabled={isLoggingOut}>
          {isLoggingOut ? 'LOGGING OUT...' : 'LOG OUT'}
        </button>
      </section>
    </main>
  )
}
