import { useEffect } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext.jsx'
import RequireAuth from './components/RequireAuth.jsx'
import RequireAgeConfirmation from './components/RequireAgeConfirmation.jsx'
import RequirePrivacyAcceptance from './components/RequirePrivacyAcceptance.jsx'
import Login from './pages/Login.jsx'
import AgeConfirmation from './pages/AgeConfirmation.jsx'
import Splash from './pages/Splash.jsx'
import Home from './pages/Home.jsx'
import Register from './Register.jsx'
import StartFlow from './pages/StartFlow.jsx'
import RequireRole from './components/RequireRole.jsx'
import WhoAreYou from './pages/WhoAreYou.jsx'
import ForgotPassword from './pages/ForgotPassword.jsx'
import ResetPassword from './pages/ResetPassword.jsx'
import AddEmail from './pages/AddEmail.jsx'
import VerifyEmail from './pages/VerifyEmail.jsx'
import CreatorSetup from './pages/CreatorSetup.jsx'
import Settings from './pages/Settings.jsx'
import PrivacyPolicy from './pages/PrivacyPolicy.jsx'
import TermsOfService from './pages/TermsOfService.jsx'
import GoogleOnboarding from './pages/GoogleOnboarding.jsx'
import PrivacyAcceptance from './pages/PrivacyAcceptance.jsx'
import Friends from './pages/Friends.jsx'
import PairClaim from './pages/PairClaim.jsx'
import { initTheme } from './lib/theme.js'

function AppRoutes() {
  const { pathname } = useLocation()

  useEffect(() => {
    const titles = {
      '/': 'TheUniGallery',
      '/start-flow': 'TheUniGallery — Start Flow',
      '/login': 'TheUniGallery — Login',
      '/confirm-age': 'TheUniGallery — Age confirmation',
      '/accept-privacy': 'TheUniGallery — Privacy Policy update',
      '/home': 'TheUniGallery',
      '/register': 'TheUniGallery — Register',
      '/google-onboarding': 'TheUniGallery — Finish account setup',
      '/forgot-password': 'TheUniGallery — Forgot password',
      '/reset-password': 'TheUniGallery — Reset password',
      '/add-email': 'TheUniGallery — Add email',
      '/verify-email': 'TheUniGallery — Verify your email',
      '/who-are-you': 'TheUniGallery — Who are you?',
      '/creator-setup': 'TheUniGallery — Creator setup',
      '/first-post': 'TheUniGallery — First post',
      '/settings': 'TheUniGallery — Settings',
      '/friends': 'TheUniGallery — Friends',
      '/privacy-policy': 'TheUniGallery — Privacy Policy',
      '/terms-of-service': 'TheUniGallery — Terms of Service',
    }
    document.title = titles[pathname] || 'TheUniGallery'
  }, [pathname])

  return (
    <Routes>
      <Route path="/" element={<Splash />} />
      <Route path="/start-flow" element={<StartFlow />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/privacy-policy" element={<PrivacyPolicy />} />
      <Route path="/terms-of-service" element={<TermsOfService />} />
      <Route path="/google-onboarding" element={<GoogleOnboarding />} />
      <Route path="/pair" element={<PairClaim />} />
      <Route path="/pair/:token" element={<PairClaim />} />
      <Route path="/connected/:pairingId" element={<PairClaim mode="byId" />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route element={<RequireAuth />}>
        <Route path="/accept-privacy" element={<PrivacyAcceptance />} />
        <Route element={<RequirePrivacyAcceptance />}>
          <Route path="/confirm-age" element={<AgeConfirmation />} />
          <Route element={<RequireAgeConfirmation />}>
            <Route path="/add-email" element={<AddEmail />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/friends" element={<Friends />} />
            <Route path="/who-are-you" element={<WhoAreYou />} />
            <Route element={<RequireRole />}>
              <Route path="/home" element={<Home />} />
              <Route path="/first-post" element={<Navigate to="/home" replace />} />
              <Route path="/creator-setup" element={<CreatorSetup />} />
              <Route path="/role-select" element={<Navigate to="/who-are-you" replace />} />
              <Route path="/client" element={<Navigate to="/home" replace />} />
              <Route path="/photographer" element={<Navigate to="/home" replace />} />
            </Route>
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

function App() {
  useEffect(() => initTheme(), [])

  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
