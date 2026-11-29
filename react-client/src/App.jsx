import { useEffect } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext.jsx'
import RequireAuth from './components/RequireAuth.jsx'
import Login from './pages/Login.jsx'
import Splash from './pages/Splash.jsx'
import Home from './pages/Home.jsx'
import Register from './Register.jsx'

function AppRoutes() {
  const { pathname } = useLocation()

  useEffect(() => {
    const titles = {
      '/': 'TheUniGallery',
      '/login': 'TheUniGallery — Login',
      '/home': 'TheUniGallery',
      '/register': 'TheUniGallery — Register',
    }
    document.title = titles[pathname] || 'TheUniGallery'
  }, [pathname])

  return (
    <Routes>
      <Route path="/" element={<Splash />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route element={<RequireAuth />}>
        <Route path="/home" element={<Home />} />
        <Route path="/role-select" element={<Navigate to="/home" replace />} />
        <Route path="/client" element={<Navigate to="/home" replace />} />
        <Route path="/photographer" element={<Navigate to="/home" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
