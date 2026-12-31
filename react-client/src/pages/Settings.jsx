import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import SocialIcon from '../components/SocialIcon.jsx'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { useAuth } from '../context/useAuth.js'
import Avatar from '../components/Avatar.jsx'
import BecomeCreatorSheet from '../components/BecomeCreatorSheet.jsx'
import {
  applyThemePreference,
  getStoredThemePreference,
  THEME_PREFERENCES,
} from '../lib/theme.js'
import FaceMatchConsentDialog from '../components/FaceMatchConsentDialog.jsx'
import BookingRequestSheet from '../components/BookingRequestSheet.jsx'
import LogoutConfirmDialog from '../components/LogoutConfirmDialog.jsx'
import ModalDialog from '../components/ModalDialog.jsx'
import {
  completeGoogleAuthorization,
  requestGoogleAuthorizationCode,
} from '../lib/googleAuth.js'
import './Settings.css'

const VIEW_TITLES = {
  account: 'SETTINGS',
  privacy: 'PRIVACY',
  notifications: 'NOTIFICATIONS',
  delete: 'DELETE ACCOUNT',
}

const NOTIFICATION_ITEMS = [
  ['messages', 'Messages'],
  ['bookings', 'Bookings'],
  ['likes', 'Likes'],
  ['comments', 'Comments'],
]

const THEME_LABELS = {
  dark: 'Dark',
  light: 'White',
  system: 'System',
}

const MESSAGE_POLICIES = [
  ['everyone', 'Everyone'],
  ['accepted_booking_clients', 'Accepted booking clients'],
  ['nobody', 'Nobody'],
]

function SettingsRow({ children, detail, action, className = '' }) {
  return (
    <div className={`settings-row${className ? ` ${className}` : ''}`}>
      <span className="settings-row__copy">
        <strong>{children}</strong>
        {detail && <span>{detail}</span>}
      </span>
      {action}
    </div>
  )
}

export default function Settings() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user, logout, refreshSession } = useAuth()
  const viewParam = searchParams.get('section')
  const view = Object.hasOwn(VIEW_TITLES, viewParam) ? viewParam : 'account'
  const creatorActive = user?.activeIdentity?.type === 'creator'
  const visibilityLabel = creatorActive
    ? (user?.creatorProfile?.available ? 'Creators Available' : 'Hidden')
    : (user?.personalSharingMode === 'friends' ? 'Friends' : 'Hidden')
  const hasCreatorProfile = user?.creatorProfileExists === true || creatorActive
  const hasLegacyCreatorData = !hasCreatorProfile &&
    user?.role === 'client' &&
    Boolean(user?.acceptBookings || user?.verified)
  const [settings, setSettings] = useState(null)
  const [settingsError, setSettingsError] = useState('')
  const [settingsAttempt, setSettingsAttempt] = useState(0)
  const [deletionSummary, setDeletionSummary] = useState(null)
  const [deletionError, setDeletionError] = useState('')
  const [deletionAttempt, setDeletionAttempt] = useState(0)
  const [actionError, setActionError] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const [pendingAction, setPendingAction] = useState('')
  const [googleActionError, setGoogleActionError] = useState('')
  const [googleActionBusy, setGoogleActionBusy] = useState(false)
  const [googleReauthPassword, setGoogleReauthPassword] = useState('')
  const [isGoogleDialogOpen, setIsGoogleDialogOpen] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [isBecomeCreatorSheetOpen, setIsBecomeCreatorSheetOpen] = useState(false)
  const [themePreference, setThemePreference] = useState(() =>
    getStoredThemePreference())
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false)
  const [savedCreators, setSavedCreators] = useState([])
  const [requestedCreatorIds, setRequestedCreatorIds] = useState([])
  const [bookingCreator, setBookingCreator] = useState(null)
  const [savedBusyId, setSavedBusyId] = useState(null)
  const [pairing, setPairing] = useState(null)
  const [pairingCode, setPairingCode] = useState('')
  const [pairingQrUrl, setPairingQrUrl] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const [isFaceConsentOpen, setIsFaceConsentOpen] = useState(false)
  const [faceConfirmAction, setFaceConfirmAction] = useState(null)
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false)
  const [exportPassword, setExportPassword] = useState('')
  const [exportError, setExportError] = useState('')
  const [featureFlags, setFeatureFlags] = useState({
    faceMatchEnabled: false,
    paywallUnlocksEnabled: false,
  })

  useEffect(() => {
    if (!creatorActive) return undefined
    let active = true
    requestJson('/api/settings/pairing')
      .then((data) => { if (active) setPairing(data.pairing || null) })
      .catch(() => { if (active) setPairing(null) })
    return () => { active = false }
  }, [creatorActive])

  useEffect(() => {
    let active = true
    requestJson('/api/saved-creators')
      .then((data) => {
        if (!active) return
        const creators = Array.isArray(data.creators) ? data.creators : []
        setSavedCreators(creators)
        setRequestedCreatorIds(
          creators.filter((c) => c.hasPendingBooking).map((c) => c.creatorIdentityId),
        )
      })
      .catch(() => { if (active) setSavedCreators([]) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    requestJson('/api/public-config')
      .then((config) => {
        if (!active || !config) return
        setFeatureFlags({
          faceMatchEnabled: config.faceMatchEnabled === true,
          paywallUnlocksEnabled: config.paywallUnlocksEnabled === true,
        })
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    requestJson('/api/settings')
      .then((data) => {
        if (active) {
          setSettings(data)
          setSettingsError('')
        }
      })
      .catch((error) => {
        if (active) setSettingsError(getErrorMessage(error, 'Could not load settings.'))
      })
    return () => { active = false }
  }, [settingsAttempt])

  useEffect(() => {
    if (view !== 'delete') return undefined
    let active = true
    requestJson('/api/account/deletion-summary')
      .then((data) => {
        if (active) {
          setDeletionSummary(data)
          setDeletionError('')
        }
      })
      .catch((error) => {
        if (active) setDeletionError(getErrorMessage(error, 'Could not load the deletion summary.'))
      })
    return () => { active = false }
  }, [view, deletionAttempt])

  function openSection(section) {
    setActionError('')
    setActionNotice('')
    if (section !== 'delete') {
      setDeletePassword('')
      setDeleteConfirmation('')
    }
    if (section === 'account') {
      setSearchParams({})
    } else {
      setSearchParams({ section })
    }
  }

  async function switchProfile(event) {
    const identityType = event.currentTarget.value
    if (!['personal', 'creator'].includes(identityType)) return
    setActionError('')
    setActionNotice('')
    setPendingAction('identity')
    try {
      await requestJson('/api/identity', {
        method: 'POST',
        body: JSON.stringify({ identityType }),
      })
      const session = await refreshSession()
      if (!session.authenticated) throw new Error('Could not refresh the active profile.')
      setActionNotice(`Switched to your ${identityType === 'creator' ? 'Creator' : 'Personal'} profile.`)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not switch profiles.'))
    } finally {
      setPendingAction('')
    }
  }

  async function updateAvailability() {
    const available = user?.creatorProfile?.available !== true
    setActionError('')
    setActionNotice('')
    setPendingAction('availability')
    try {
      await requestJson('/api/availability', {
        method: 'POST',
        body: JSON.stringify({ available }),
      })
      const session = await refreshSession()
      if (!session.authenticated) throw new Error('Could not refresh your settings.')
      setActionNotice(available ? 'Map visibility is on.' : 'Map visibility is off.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update map visibility.'))
    } finally {
      setPendingAction('')
    }
  }

  async function generatePairing() {
    setActionError('')
    setActionNotice('')
    setPairingBusy(true)
    try {
      const data = await requestJson('/api/settings/pairing', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setPairing({
        id: data.pairingId,
        status: 'waiting',
        claimedByName: null,
        expiresAt: data.expiresAt,
        createdAt: Date.now(),
      })
      setPairingCode(data.code || '')
      try {
        setPairingQrUrl(await QRCode.toDataURL(
          `${window.location.origin}/pair/${data.token}`,
          { width: 240, margin: 1 },
        ))
      } catch {
        setPairingQrUrl('')
      }
      setActionNotice('QR pairing created. Show it to your student — it expires in 24 hours.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not create QR pairing.'))
    } finally {
      setPairingBusy(false)
    }
  }

  async function revokePairing() {
    setActionError('')
    setActionNotice('')
    setPairingBusy(true)
    try {
      await requestJson('/api/settings/pairing/revoke', {
        method: 'POST',
        body: JSON.stringify({ pairingId: pairing?.id }),
      })
      setPairing(null)
      setPairingCode('')
      setPairingQrUrl('')
      setActionNotice('QR pairing cancelled.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not cancel QR pairing.'))
    } finally {
      setPairingBusy(false)
    }
  }

  async function removeSavedCreator(creator) {
    const previous = savedCreators
    setActionError('')
    setSavedBusyId(creator.creatorIdentityId)
    setSavedCreators((current) =>
      current.filter((entry) => entry.creatorIdentityId !== creator.creatorIdentityId))
    try {
      await requestJson('/api/saved-creators/remove', {
        method: 'POST',
        body: JSON.stringify({ creatorIdentityId: creator.creatorIdentityId }),
      })
    } catch (error) {
      setSavedCreators(previous)
      setActionError(getErrorMessage(error, 'Could not remove this saved photographer.'))
    } finally {
      setSavedBusyId(null)
    }
  }

  async function updatePeopleYouMayKnow(next) {
    setActionError('')
    setActionNotice('')
    setPendingAction('people-you-may-know')
    try {
      await requestJson('/api/settings/people-you-may-know', {
        method: 'POST',
        body: JSON.stringify(next),
      })
      setSettings((current) => (current ? { ...current, ...next } : current))
      const session = await refreshSession()
      if (!session.authenticated) throw new Error('Could not refresh your settings.')
      setActionNotice('People you may know settings saved.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update People you may know settings.'))
    } finally {
      setPendingAction('')
    }
  }

  async function updateGeminiMatching() {
    const allowGeminiPhotoMatching = user?.allowGemini !== true
    setActionError('')
    setActionNotice('')
    setPendingAction('gemini-matching')
    try {
      await requestJson('/api/settings/gemini-matching', {
        method: 'POST',
        body: JSON.stringify({ allowGeminiPhotoMatching }),
      })
      const session = await refreshSession()
      if (!session.authenticated) throw new Error('Could not refresh your settings.')
      setActionNotice(allowGeminiPhotoMatching
        ? 'Gemini photo matching is on. New uploads may be checked automatically for consented clients, and clients can use Visual Match on your gallery.'
        : 'Gemini photo matching is off. New uploads will not be auto-matched and clients can no longer search your gallery.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update Gemini photo matching.'))
    } finally {
      setPendingAction('')
    }
  }

  async function updateFaceMatch(faceMatchOptIn) {
    setActionError('')
    setActionNotice('')
    setPendingAction('face-match')
    try {
      const data = await requestJson('/api/settings/privacy', {
        method: 'POST',
        body: JSON.stringify({ faceMatchOptIn }),
      })
      setSettings((current) => ({ ...current, faceMatchOptIn: data.faceMatchOptIn }))
      setActionNotice(faceMatchOptIn
        ? 'Visual match is on. Your saved reference photo may be used for matching, including automatic checks when new creator photos are uploaded.'
        : 'Find my photos is off. Your saved reference photo and AI-match results were deleted.')
      return true
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update face matching.'))
      return false
    } finally {
      setPendingAction('')
    }
  }

  async function agreeToFaceMatch() {
    if (await updateFaceMatch(true)) setIsFaceConsentOpen(false)
  }

  function handleFaceMatchToggle() {
    if (settings?.faceMatchOptIn === true) {
      setFaceConfirmAction('off')
    } else {
      setIsFaceConsentOpen(true)
    }
  }

  async function confirmFaceAction() {
    const action = faceConfirmAction
    setFaceConfirmAction(null)
    if (action === 'off') await updateFaceMatch(false)
    if (action === 'delete') await deleteFaceData()
  }

  async function deleteFaceData() {
    setActionError('')
    setActionNotice('')
    setPendingAction('face-data')
    try {
      await requestJson('/api/settings/face-data/delete', { method: 'POST' })
      setSettings((current) => ({ ...current, faceMatchOptIn: false }))
      await refreshSession()
      setActionNotice('Your saved reference photo and AI-match results were deleted.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not delete saved face data.'))
    } finally {
      setPendingAction('')
    }
  }

  function openExportDialog() {
    setActionError('')
    setActionNotice('')
    setExportError('')
    setExportPassword('')
    setIsExportDialogOpen(true)
  }

  async function handleExportSubmit(password) {
    if (settings?.passwordLoginEnabled && !password.trim()) {
      setExportError('Enter your password to download your data.')
      return
    }
    setActionError('')
    setActionNotice('')
    setExportError('')
    setPendingAction('export')
    try {
      let body = {}
      if (settings?.passwordLoginEnabled) {
        body = { password }
      } else {
        const { code, state } = await requestGoogleAuthorizationCode('export')
        await completeGoogleAuthorization({ code, state })
      }
      const response = await fetch('/api/account/export', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new Error(data?.error || 'Could not download your data.')
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'theunigallery-account-export.json'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setIsExportDialogOpen(false)
      setExportPassword('')
      setActionNotice('Your data download has started.')
    } catch (error) {
      const message = getErrorMessage(error, 'Could not download your data.')
      setExportError(message)
      setActionError(message)
    } finally {
      setPendingAction('')
    }
  }

  async function updateMessagePolicy(event) {
    const messagePolicy = event.currentTarget.value
    setActionError('')
    setActionNotice('')
    setPendingAction('message-policy')
    try {
      const data = await requestJson('/api/settings/privacy', {
        method: 'POST',
        body: JSON.stringify({ messagePolicy }),
      })
      setSettings((current) => ({ ...current, messagePolicy: data.messagePolicy }))
      setActionNotice('Message policy saved.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not save your message policy.'))
    } finally {
      setPendingAction('')
    }
  }

  async function updateNotification(key, enabled) {
    setActionError('')
    setActionNotice('')
    setPendingAction(`notification:${key}`)
    try {
      const data = await requestJson('/api/settings/notifications', {
        method: 'POST',
        body: JSON.stringify({ [key]: enabled }),
      })
      setSettings((current) => ({ ...current, notifications: data.notifications }))
      setActionNotice(`${NOTIFICATION_ITEMS.find(([itemKey]) => itemKey === key)?.[1]} preference saved.`)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not save notification preferences.'))
    } finally {
      setPendingAction('')
    }
  }

  async function unblockUser(userId) {
    setActionError('')
    setActionNotice('')
    setPendingAction(`unblock:${userId}`)
    try {
      const data = await requestJson(`/api/settings/blocks/${userId}/remove`, {
        method: 'POST',
      })
      setSettings((current) => ({ ...current, blockedUsers: data.blockedUsers }))
      setActionNotice('User unblocked.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not unblock this user.'))
    } finally {
      setPendingAction('')
    }
  }

  async function changePassword(event) {
    event.preventDefault()
    setActionError('')
    setActionNotice('')
    if (newPassword !== confirmNewPassword) {
      setActionError('The new passwords do not match.')
      return
    }
    setPendingAction('password')
    try {
      await requestJson('/api/settings/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      setCurrentPassword('')
      setNewPassword('')
      setConfirmNewPassword('')
      setActionNotice('Password changed.')
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not change your password.'))
    } finally {
      setPendingAction('')
    }
  }

  function openGoogleDialog() {
    setGoogleActionError('')
    setGoogleReauthPassword('')
    setIsGoogleDialogOpen(true)
  }

  function closeGoogleDialog() {
    if (googleActionBusy) return
    setIsGoogleDialogOpen(false)
    setGoogleReauthPassword('')
    setGoogleActionError('')
  }

  async function linkGoogleAccount() {
    setGoogleActionError('')
    setGoogleActionBusy(true)
    try {
      const authorization = await requestGoogleAuthorizationCode('link')
      await completeGoogleAuthorization({
        ...authorization,
        ...(settings?.passwordLoginEnabled
          ? { currentPassword: googleReauthPassword }
          : {}),
      })
      setGoogleReauthPassword('')
      setSettings((current) => ({ ...current, googleLinked: true }))
      setActionNotice('Google account linked.')
      setIsGoogleDialogOpen(false)
    } catch (error) {
      setGoogleActionError(getErrorMessage(error, 'Could not link Google.'))
    } finally {
      setGoogleActionBusy(false)
    }
  }

  async function unlinkGoogleAccount() {
    setGoogleActionError('')
    setGoogleActionBusy(true)
    try {
      if (settings?.passwordLoginEnabled) {
        await requestJson('/api/auth/google/unlink', {
          method: 'POST',
          body: JSON.stringify({ currentPassword: googleReauthPassword }),
        })
      } else {
        const authorization = await requestGoogleAuthorizationCode('unlink')
        await completeGoogleAuthorization(authorization)
      }
      setGoogleReauthPassword('')
      setSettings((current) => ({ ...current, googleLinked: false }))
      setActionNotice('Google account unlinked.')
      setIsGoogleDialogOpen(false)
    } catch (error) {
      setGoogleActionError(getErrorMessage(error, 'Could not unlink Google.'))
    } finally {
      setGoogleActionBusy(false)
    }
  }

  async function setPasswordWithGoogle(event) {
    event.preventDefault()
    setActionError('')
    setActionNotice('')
    if (newPassword !== confirmNewPassword) {
      setActionError('The new passwords do not match.')
      return
    }
    setGoogleActionBusy(true)
    try {
      const authorization = await requestGoogleAuthorizationCode('set-password')
      await completeGoogleAuthorization({
        ...authorization,
        newPassword,
      })
      setNewPassword('')
      setConfirmNewPassword('')
      setSettings((current) => ({ ...current, passwordLoginEnabled: true }))
      await refreshSession()
      setActionNotice('Password set. Other sessions were signed out.')
      setIsGoogleDialogOpen(false)
    } catch (error) {
      setGoogleActionError(getErrorMessage(error, 'Could not set your password.'))
    } finally {
      setGoogleActionBusy(false)
    }
  }

  async function deleteAccount(event) {
    event.preventDefault()
    setActionError('')
    setActionNotice('')
    setPendingAction('delete')
    try {
      await requestJson('/api/account/delete', {
        method: 'POST',
        body: JSON.stringify({ confirmed: true, password: deletePassword }),
      })
      await refreshSession()
      navigate('/login', { replace: true })
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not delete your account.'))
    } finally {
      setPendingAction('')
    }
  }

  async function deleteGoogleAccount(event) {
    event.preventDefault()
    setActionError('')
    setActionNotice('')
    setPendingAction('delete')
    try {
      const { code, state } = await requestGoogleAuthorizationCode('delete')
      await completeGoogleAuthorization({ code, state, confirmed: true })
      await refreshSession()
      navigate('/login', { replace: true })
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not delete your account.'))
    } finally {
      setPendingAction('')
    }
  }

  async function handleLogout() {
    setActionError('')
    setActionNotice('')
    setPendingAction('logout')
    try {
      await logout()
      navigate('/login', { replace: true })
      return true
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not log out.'))
      return false
    } finally {
      setPendingAction('')
    }
  }

  const showSupport = typeof settings?.supportEmail === 'string' &&
    settings.supportEmail.includes('@') &&
    !settings.supportEmail.includes('REPLACE_WITH_')

  return (
    <main className="settings-screen">
      <div className="settings-shell">
        <header className="settings-header">
          <button
            aria-label={view === 'account' ? 'Back to profile' : 'Back to settings'}
            className="settings-header__back settings-header__back--label"
            onClick={() => view === 'account' ? navigate('/home', { state: { openProfile: true } }) : openSection('account')}
            type="button"
          >
            {'‹ Back'}
          </button>
          <div>
            <p className="settings-header__eyebrow">THEUNIGALLERY</p>
            <h1>{VIEW_TITLES[view]}</h1>
          </div>
        </header>

        {(actionError || actionNotice) && (
          <p
            className={actionError ? 'settings-message settings-message--error' : 'settings-message'}
            role={actionError ? 'alert' : 'status'}
            aria-live={actionError ? 'assertive' : 'polite'}
          >
            {actionError || actionNotice}
          </p>
        )}

        {settingsError ? (
          <section className="settings-card settings-error-card">
            <p role="alert">{settingsError}</p>
            <button
              className="settings-pill"
              onClick={() => setSettingsAttempt((attempt) => attempt + 1)}
              type="button"
            >
              TRY AGAIN
            </button>
          </section>
        ) : !settings ? (
          <section className="settings-card" role="status" aria-live="polite">
            Loading settings…
          </section>
        ) : (
          <>
            {view === 'account' && (
              <>
                <section className="settings-card" aria-labelledby="settings-account-title">
                  <p className="settings-card__eyebrow" id="settings-account-title">ACCOUNT</p>
                  <SettingsRow
                    detail={settings.email || 'No email address'}
                    action={settings.emailVerified
                      ? <span className="settings-badge settings-badge--success">✓ Verified</span>
                      : settings.email
                        ? <Link className="settings-link-pill" to="/verify-email">Verify</Link>
                        : null}
                  >
                    Email
                  </SettingsRow>
                  <details className="settings-password">
                    <summary>Change password</summary>
                    <form className="settings-form" onSubmit={changePassword}>
                      <label>
                        <span>Current password</span>
                        <input
                          autoComplete="current-password"
                          maxLength={128}
                          onChange={(event) => setCurrentPassword(event.target.value)}
                          required
                          type="password"
                          value={currentPassword}
                        />
                      </label>
                      <label>
                        <span>New password</span>
                        <input
                          autoComplete="new-password"
                          maxLength={128}
                          minLength={8}
                          onChange={(event) => setNewPassword(event.target.value)}
                          required
                          type="password"
                          value={newPassword}
                        />
                      </label>
                      <label>
                        <span>Confirm new password</span>
                        <input
                          autoComplete="new-password"
                          maxLength={128}
                          minLength={8}
                          onChange={(event) => setConfirmNewPassword(event.target.value)}
                          required
                          type="password"
                          value={confirmNewPassword}
                        />
                      </label>
                      <button
                        className="settings-pill"
                        disabled={pendingAction === 'password'}
                        type="submit"
                      >
                        {pendingAction === 'password' ? 'SAVING…' : 'UPDATE PASSWORD'}
                      </button>
                    </form>
                  </details>
                </section>

                <section className="settings-card" aria-labelledby="settings-linked-title">
                  <p className="settings-card__eyebrow" id="settings-linked-title">LINKED ACCOUNTS</p>
                  <button
                    aria-haspopup="dialog"
                    className="settings-provider-row"
                    onClick={openGoogleDialog}
                    type="button"
                  >
                    <span className="settings-provider-icon" aria-hidden="true">
                      <SocialIcon provider="google" />
                    </span>
                    <strong>Google</strong>
                    <span className="settings-provider-status">
                      {settings.googleLinked
                        ? 'Google: Linked'
                        : 'Link to Google'}
                    </span>
                    {settings.googleLinked && settings.passwordLoginEnabled && (
                      <button
                        className="settings-link-pill"
                        aria-label="Unlink Google account"
                        onClick={() => void unlinkGoogleAccount()}
                        type="button"
                      >
                        Unlink
                      </button>
                    )}
                    <span className="settings-provider-chevron" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </section>

                <section className="settings-card" aria-labelledby="settings-profile-title">
                  <p className="settings-card__eyebrow" id="settings-profile-title">PROFILE</p>
                  {!hasCreatorProfile ? (
                    <SettingsRow
                      detail="Portfolio, bookings and a custom map pin"
                      action={(
                        <button
                          className="settings-link-pill"
                          onClick={() => setIsBecomeCreatorSheetOpen(true)}
                          type="button"
                        >
                          Set up
                        </button>
                      )}
                    >
                      {hasLegacyCreatorData ? 'Finish creator setup' : 'Become a Creator'}
                    </SettingsRow>
                  ) : (
                    <SettingsRow
                      detail="Business name, category, prices and portfolio"
                      action={(
                        <button
                          className="settings-link-pill"
                          onClick={() => navigate('/creator-setup')}
                          type="button"
                        >
                          Edit
                        </button>
                      )}
                    >
                      Edit Creator Profile
                    </SettingsRow>
                  )}
                  {user?.creatorProfileExists && (
                    <SettingsRow
                      detail="Choose which profile is active"
                      action={(
                        <select
                          aria-label="Switch active profile"
                          className="settings-select settings-select--pill"
                          disabled={pendingAction === 'identity'}
                          onChange={switchProfile}
                          value={user?.activeIdentity?.type === 'creator' ? 'creator' : 'personal'}
                        >
                          <option value="personal">Personal</option>
                          <option value="creator">Creator</option>
                        </select>
                      )}
                    >
                      Switch profile
                    </SettingsRow>
                  )}
                  <button
                    className="settings-row-button settings-row-button--danger"
                    disabled={pendingAction === 'logout'}
                    onClick={() => setIsLogoutConfirmOpen(true)}
                    type="button"
                  >
                    {pendingAction === 'logout' ? 'Logging out…' : 'Log out'}
                  </button>
                </section>

                <section className="settings-card" aria-labelledby="settings-saved-title">
                  <p className="settings-card__eyebrow" id="settings-saved-title">SAVED / BOOKMARKED</p>
                  {savedCreators.length === 0 ? (
                    <p className="settings-help">
                      No saved photographers yet. Tap Save on a post to keep a photographer here.
                    </p>
                  ) : (
                    savedCreators.map((creator) => (
                      <SettingsRow
                        detail={`${creator.category ? `${creator.category} · ` : ''}@${creator.username}`}
                        key={creator.creatorIdentityId}
                        action={(
                          <span className="settings-saved__actions">
                            {creator.hasPendingBooking ||
                            requestedCreatorIds.includes(creator.creatorIdentityId) ? (
                              <span className="settings-saved__requested" role="status">
                                Requested
                              </span>
                            ) : (
                              <button
                                className="settings-pill"
                                disabled={!user?.emailVerified ||
                                  savedBusyId === creator.creatorIdentityId}
                                onClick={() => setBookingCreator(creator)}
                                type="button"
                              >
                                Request Booking
                              </button>
                            )}
                            <button
                              className="settings-link-pill"
                              disabled={savedBusyId === creator.creatorIdentityId}
                              onClick={() => void removeSavedCreator(creator)}
                              type="button"
                            >
                              Remove
                            </button>
                          </span>
                        )}
                      >
                        {creator.businessName}
                      </SettingsRow>
                    ))
                  )}
                </section>

                <section className="settings-card" aria-labelledby="settings-appearance-title">
                  <p className="settings-card__eyebrow" id="settings-appearance-title">APPEARANCE</p>
                  <SettingsRow detail="Dark is the classic look. White is bright and clean. System follows your phone.">
                    Theme
                  </SettingsRow>
                  <div className="settings-theme-options" role="group" aria-label="Theme">
                    {THEME_PREFERENCES.map((preference) => (
                      <button
                        aria-pressed={themePreference === preference}
                        className={themePreference === preference ? 'is-active' : ''}
                        key={preference}
                        onClick={() => {
                          setThemePreference(preference)
                          applyThemePreference(preference)
                        }}
                        type="button"
                      >
                        {THEME_LABELS[preference]}
                      </button>
                    ))}
                  </div>
                </section>

                <nav className="settings-card settings-section-nav" aria-label="Settings sections">
                  <button onClick={() => openSection('privacy')} type="button">
                    Privacy and safety <span aria-hidden="true">›</span>
                  </button>
                  <button onClick={() => openSection('notifications')} type="button">
                    Notifications, Legal and About <span aria-hidden="true">›</span>
                  </button>
                  <button onClick={() => openSection('delete')} type="button">
                    Delete account <span aria-hidden="true">›</span>
                  </button>
                </nav>
              </>
            )}

            {view === 'privacy' && (
              <>
                <section className="settings-card" aria-labelledby="settings-radar-title">
                  <p className="settings-card__eyebrow" id="settings-radar-title">RADAR & LOCATION DEFAULTS</p>
                  <SettingsRow
                    detail={`Current visibility: ${visibilityLabel}. People only ever see which ring you're in — 50 m, 100 m or 200 m — never your exact location.`}
                    action={(
                      <button
                        className="settings-link-pill"
                        onClick={() => navigate('/home', { state: { openSharing: true } })}
                        type="button"
                      >
                        Map sharing
                      </button>
                    )}
                  >
                    Radar & location defaults
                  </SettingsRow>
                </section>

                <section className="settings-card" aria-labelledby="settings-pymk-title">
                  <p className="settings-card__eyebrow" id="settings-pymk-title">PEOPLE YOU MAY KNOW</p>
                  <SettingsRow
                    detail="Off by default. When on, Discover can show people you may know using only mutual accepted friends — two or more mutuals are required. Your location, radar, events, bookings, and creator connections are never used. Turn this off to hide the rail."
                    action={(
                      <button
                        aria-label={`Show people you may know ${settings.hidePeopleYouMayKnow === false ? 'on' : 'off'}`}
                        aria-pressed={settings.hidePeopleYouMayKnow === false}
                        className={`settings-switch${settings.hidePeopleYouMayKnow === false ? ' is-on' : ''}`}
                        disabled={pendingAction === 'people-you-may-know'}
                        onClick={() => void updatePeopleYouMayKnow({
                          hidePeopleYouMayKnow: settings.hidePeopleYouMayKnow === false,
                        })}
                        type="button"
                      >
                        <span />
                      </button>
                    )}
                  >
                    Show people you may know
                  </SettingsRow>
                  <SettingsRow
                    detail="Off by default. When on, other students can see your name, profile photo, and mutual-friend count when you share two or more mutual accepted friends. Only mutual friends are used — never your location, radar, events, bookings, or creator connections."
                    action={(
                      <button
                        aria-label={`Let others find me through mutual friends ${settings.suggestMe === true ? 'on' : 'off'}`}
                        aria-pressed={settings.suggestMe === true}
                        className={`settings-switch${settings.suggestMe === true ? ' is-on' : ''}`}
                        disabled={pendingAction === 'people-you-may-know'}
                        onClick={() => void updatePeopleYouMayKnow({
                          suggestMe: settings.suggestMe !== true,
                        })}
                        type="button"
                      >
                        <span />
                      </button>
                    )}
                  >
                    Let others find me through mutual friends
                  </SettingsRow>
                </section>

                {creatorActive && (
                  <section className="settings-card" aria-labelledby="settings-creator-visibility">
                    <p className="settings-card__eyebrow" id="settings-creator-visibility">CREATOR VISIBILITY</p>
                    <SettingsRow
                      detail={user?.creatorProfile?.available
                        ? 'Students nearby can find you.'
                        : 'You are hidden from nearby search.'}
                      action={(
                        <button
                          aria-label={`Show me on the map ${user?.creatorProfile?.available ? 'on' : 'off'}`}
                          aria-pressed={user?.creatorProfile?.available === true}
                          className={`settings-switch${user?.creatorProfile?.available ? ' is-on' : ''}`}
                          disabled={pendingAction === 'availability'}
                          onClick={() => void updateAvailability()}
                          type="button"
                        >
                          <span />
                        </button>
                      )}
                    >
                      Show me on the map
                    </SettingsRow>
                    <SettingsRow
                      detail="When on, eligible clients can use Visual Match on your public gallery, and new uploads may be checked automatically in the background against saved reference photos from clients who consented. Your photos are sent to Google Gemini for matching."
                      action={(
                        <button
                          aria-label={`Gemini photo matching ${user?.allowGemini ? 'on' : 'off'}`}
                          aria-pressed={user?.allowGemini === true}
                          className={`settings-switch${user?.allowGemini ? ' is-on' : ''}`}
                          disabled={pendingAction === 'gemini-matching'}
                          onClick={() => void updateGeminiMatching()}
                          type="button"
                        >
                          <span />
                        </button>
                      )}
                    >
                      Gemini photo matching
                    </SettingsRow>
                    <div className="settings-field">
                      <label htmlFor="settings-message-policy">Who can message me</label>
                      <select
                        id="settings-message-policy"
                        className="settings-select"
                        disabled={pendingAction === 'message-policy'}
                        onChange={(event) => void updateMessagePolicy(event)}
                        value={settings.messagePolicy || 'everyone'}
                      >
                        {MESSAGE_POLICIES.map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                      <span className="settings-help">This applies to messages sent to your Creator identity.</span>
                    </div>
                  </section>
                )}

                {creatorActive && (
                  <section className="settings-card" aria-labelledby="settings-pairing-title">
                    <p className="settings-card__eyebrow" id="settings-pairing-title">QR STUDENT PAIRING</p>
                    <p className="settings-help">
                      Show a student your QR code (or give them the 6-digit code). When they
                      connect, only that student can see photos you share as "Only my paired
                      student". The QR expires in 24 hours.
                    </p>
                    {pairing?.status === 'claimed' ? (
                      <>
                        <p className="settings-help">
                          Paired with <strong>{pairing.claimedByName || 'a student'}</strong>.
                          Only this student can see your paired photos.
                        </p>
                        <button
                          className="settings-outline-button settings-outline-button--danger"
                          disabled={pairingBusy}
                          onClick={() => void revokePairing()}
                          type="button"
                        >
                          {pairingBusy ? 'Cancelling…' : 'Cancel pairing'}
                        </button>
                      </>
                    ) : pairingQrUrl ? (
                      <>
                        <img
                          alt="QR code for student pairing"
                          className="settings-pairing__qr"
                          src={pairingQrUrl}
                        />
                        {pairingCode && (
                          <p className="settings-pairing__code">{pairingCode}</p>
                        )}
                        <p className="settings-help">
                          Ask the student to scan this QR code or enter the code above.
                          {pairing?.expiresAt
                            ? ` Expires ${new Date(pairing.expiresAt).toLocaleString()}.`
                            : ''}
                        </p>
                        <button
                          className="settings-outline-button settings-outline-button--danger"
                          disabled={pairingBusy}
                          onClick={() => void revokePairing()}
                          type="button"
                        >
                          {pairingBusy ? 'Cancelling…' : 'Cancel QR code'}
                        </button>
                      </>
                    ) : (
                      <>
                        {pairing && (
                          <p className="settings-help">
                            {pairing.bookingId && pairing.studentName
                              ? `Generated for your booking with ${pairing.studentName}. `
                              : ''}
                            You have a QR code waiting for a student. Generate a new one to
                            show it again — the old one stops working.
                          </p>
                        )}
                        <button
                          className="settings-pill"
                          disabled={pairingBusy}
                          onClick={() => void generatePairing()}
                          type="button"
                        >
                          {pairingBusy
                            ? 'Creating…'
                            : pairing
                              ? 'Generate new QR code'
                              : 'Generate QR code'}
                        </button>
                      </>
                    )}
                  </section>
                )}

                {featureFlags.faceMatchEnabled && (
                  <section className="settings-card" aria-labelledby="settings-face-match">
                    <p className="settings-card__eyebrow" id="settings-face-match">VISUAL MATCH</p>
                    <SettingsRow
                      detail="When on, Visual Match can run automatically in the background when Digital Creators upload new photos, and when you use Find My Photos. Your saved reference photo is compared with eligible uploaded creator photos using Google Gemini. Matches can be wrong. Turn it off or delete your reference image any time to delete the reference photo and results."
                      action={(
                        <button
                          aria-label={`Visual match ${settings.faceMatchOptIn ? 'on' : 'off'}`}
                          aria-pressed={settings.faceMatchOptIn === true}
                          className={`settings-switch${settings.faceMatchOptIn ? ' is-on' : ''}`}
                          disabled={pendingAction === 'face-match'}
                          onClick={handleFaceMatchToggle}
                          type="button"
                        >
                          <span />
                        </button>
                      )}
                    >
                      Visual match
                    </SettingsRow>
                    {settings.faceMatchConsentStale && (
                      <p className="settings-help" role="status">
                        Your saved consent is for an older version, so Visual
                        Match is off. Your reference photo is kept but is not
                        used until you agree again.
                      </p>
                    )}
                    <button
                      className="settings-outline-button settings-outline-button--danger"
                      disabled={pendingAction === 'face-data'}
                      onClick={() => setFaceConfirmAction('delete')}
                      type="button"
                    >
                      {pendingAction === 'face-data' ? 'Deleting…' : 'Delete my reference image'}
                    </button>
                  </section>
                )}

                <section className="settings-card" aria-labelledby="settings-blocked-title">
                  <p className="settings-card__eyebrow" id="settings-blocked-title">BLOCKED USERS</p>
                  {Array.isArray(settings.blockedUsers) && settings.blockedUsers.length > 0 ? (
                    <ul className="settings-block-list">
                      {settings.blockedUsers.map((blockedUser) => (
                        <li key={blockedUser.id}>
                          <Avatar
                            className="settings-block-avatar"
                            name={blockedUser.displayName}
                            role="student"
                          />
                          <strong>{blockedUser.displayName}</strong>
                          {blockedUser.username ? '@' + blockedUser.username : ''}
                          <button
                            aria-label={`Unblock ${blockedUser.displayName}`}
                            className="settings-link-pill"
                            disabled={pendingAction === `unblock:${blockedUser.id}`}
                            onClick={() => void unblockUser(blockedUser.id)}
                            type="button"
                          >
                            {pendingAction === `unblock:${blockedUser.id}` ? 'WAIT…' : 'UNBLOCK'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="settings-help">You haven’t blocked anyone.</p>
                  )}
                </section>
              </>
            )}

            {view === 'notifications' && (
              <>
                <section className="settings-card" aria-labelledby="settings-notify-title">
                  <p className="settings-card__eyebrow" id="settings-notify-title">NOTIFY ME ABOUT</p>
                  {NOTIFICATION_ITEMS.map(([key, label]) => {
                    const enabled = settings.notifications?.[key]
                    if (typeof enabled !== 'boolean') return null
                    return (
                      <SettingsRow
                        key={key}
                        action={(
                          <button
                            aria-label={`${label} notifications ${enabled ? 'on' : 'off'}`}
                            aria-pressed={enabled}
                            className={`settings-switch${enabled ? ' is-on' : ''}`}
                            disabled={pendingAction === `notification:${key}`}
                            onClick={() => void updateNotification(key, !enabled)}
                            type="button"
                          >
                            <span />
                          </button>
                        )}
                      >
                        {label}
                      </SettingsRow>
                    )
                  })}
                  <p className="settings-help">
                    These preferences are saved. Push alerts are not available yet.
                  </p>
                </section>

                <section className="settings-card" aria-labelledby="settings-legal-title">
                  <p className="settings-card__eyebrow" id="settings-legal-title">LEGAL AND ABOUT</p>
                  <Link className="settings-link-row" to="/terms-of-service">
                    Terms of Service <span aria-hidden="true">›</span>
                  </Link>
                  <Link className="settings-link-row" to="/privacy-policy">
                    Privacy Policy <span aria-hidden="true">›</span>
                  </Link>
                  <button
                    className="settings-link-row"
                    disabled={pendingAction === 'export'}
                    onClick={openExportDialog}
                    type="button"
                  >
                    {pendingAction === 'export' ? 'Preparing download…' : 'Download my data'}
                    <span aria-hidden="true">›</span>
                  </button>
                  {showSupport && (
                    <a className="settings-link-row" href={`mailto:${settings.supportEmail}`}>
                      Contact support <span aria-hidden="true">›</span>
                    </a>
                  )}
                  {settings.appVersion && (
                    <SettingsRow action={<span className="settings-row__value">{settings.appVersion}</span>}>
                      App version
                    </SettingsRow>
                  )}
                </section>
              </>
            )}

            {view === 'delete' && (
              <section className="settings-card settings-delete-card" aria-labelledby="settings-delete-title">
                {deletionError ? (
                  <div className="settings-delete-summary">
                    <p role="alert">{deletionError}</p>
                    <button
                      className="settings-pill"
                      onClick={() => setDeletionAttempt((attempt) => attempt + 1)}
                      type="button"
                    >
                      RETRY
                    </button>
                  </div>
                ) : !deletionSummary ? (
                  <p role="status" aria-live="polite">Loading deletion summary…</p>
                ) : (
                  <>
                    <div className="settings-delete-title">
                      <span aria-hidden="true">!</span>
                      <div>
                        <h2 id="settings-delete-title">This can’t be undone</h2>
                        <p>Deleting removes:</p>
                      </div>
                    </div>
                    <ul className="settings-delete-list">
                      {deletionSummary.willDelete?.map((item) => <li key={item}>{item}</li>)}
                    </ul>
                    {deletionSummary.retainedEvidence && (
                      <p className="settings-delete-note">{deletionSummary.retainedEvidence}</p>
                    )}
                    {deletionSummary.fileScope && (
                      <p className="settings-delete-note">{deletionSummary.fileScope}</p>
                    )}
                    {deletionSummary.backups && (
                      <p className="settings-delete-note">{deletionSummary.backups}</p>
                    )}
                    {deletionSummary.hasAcceptedFutureBooking && (
                      <p className="settings-delete-warning" role="alert">
                        Resolve your accepted future bookings before deleting your account.
                      </p>
                    )}
                    {user?.role === 'admin' && (
                      <p className="settings-delete-warning" role="alert">
                        Admin accounts cannot be deleted here.
                      </p>
                    )}
                    {deletionSummary.canDelete && user?.role !== 'admin' ? (
                      settings?.passwordLoginEnabled === false ? (
                        <form className="settings-form settings-delete-form" onSubmit={deleteGoogleAccount}>
                          <p className="settings-help">
                            This account uses Google to sign in. Authorize with Google to confirm it’s you.
                          </p>
                          <label>
                            <span>Type DELETE to confirm</span>
                            <input
                              autoComplete="off"
                              onChange={(event) => setDeleteConfirmation(event.target.value)}
                              placeholder="DELETE"
                              required
                              value={deleteConfirmation}
                            />
                          </label>
                          <button
                            className="settings-pill settings-pill--danger"
                            disabled={pendingAction === 'delete' || deleteConfirmation !== 'DELETE'}
                            type="submit"
                          >
                            {pendingAction === 'delete' ? 'WAITING FOR GOOGLE…' : 'DELETE WITH GOOGLE'}
                          </button>
                        </form>
                      ) : (
                        <form className="settings-form settings-delete-form" onSubmit={deleteAccount}>
                          <label>
                            <span>Confirm it’s you</span>
                            <input
                              autoComplete="current-password"
                              maxLength={128}
                              onChange={(event) => setDeletePassword(event.target.value)}
                              placeholder="Enter your password"
                              required
                              type="password"
                              value={deletePassword}
                            />
                          </label>
                          <label>
                            <span>Type DELETE to confirm</span>
                            <input
                              autoComplete="off"
                              onChange={(event) => setDeleteConfirmation(event.target.value)}
                              placeholder="DELETE"
                              required
                              value={deleteConfirmation}
                            />
                          </label>
                          <button
                            className="settings-pill settings-pill--danger"
                            disabled={pendingAction === 'delete' ||
                              !deletePassword || deleteConfirmation !== 'DELETE'}
                            type="submit"
                          >
                            {pendingAction === 'delete' ? 'DELETING…' : 'DELETE MY ACCOUNT'}
                          </button>
                        </form>
                      )
                    ) : !deletionSummary.hasAcceptedFutureBooking && user?.role !== 'admin' ? (
                      <p className="settings-delete-warning" role="alert">
                        Account deletion is not currently available.
                      </p>
                    ) : null}
                    <button
                      className="settings-cancel"
                      onClick={() => openSection('account')}
                      type="button"
                    >
                      Cancel
                    </button>
                  </>
                )}
              </section>
            )}
          </>
        )}

        <footer className="settings-footer">
          <Brand compact />
        </footer>
      </div>
      {isBecomeCreatorSheetOpen && !hasCreatorProfile && (
        <BecomeCreatorSheet
          hasLegacyCreatorData={hasLegacyCreatorData}
          onClose={() => setIsBecomeCreatorSheetOpen(false)}
          onContinue={() => {
            setIsBecomeCreatorSheetOpen(false)
            navigate('/creator-setup')
          }}
        />
      )}
      {bookingCreator && (
        <BookingRequestSheet
          creator={{
            id: bookingCreator.creatorIdentityId,
            businessName: bookingCreator.businessName,
            hourlyRate: bookingCreator.hourlyRate,
            acceptBookings: bookingCreator.acceptBookings,
          }}
          onClose={() => setBookingCreator(null)}
          onCreated={() => {
            setRequestedCreatorIds((current) =>
              current.includes(bookingCreator.creatorIdentityId)
                ? current
                : [...current, bookingCreator.creatorIdentityId])
            setBookingCreator(null)
            setActionNotice('Booking request sent.')
          }}
        />
      )}
      {isGoogleDialogOpen && (
        <ModalDialog
          busy={googleActionBusy}
          describedBy="google-dialog-body"
          labelledBy="google-dialog-title"
          onClose={closeGoogleDialog}
        >
          <h2 className="modal-dialog__title" id="google-dialog-title">
            Google account
          </h2>
          <div className="modal-dialog__body" id="google-dialog-body">
            <p>
              {settings.googleLinked
                ? settings.passwordLoginEnabled
                  ? 'Your Google account is linked. Confirm your password to unlink it.'
                  : 'Your Google account is linked. Set a password to enable unlinking.'
                : 'Link your Google account to sign in with Google.'}
            </p>
            {settings.passwordLoginEnabled && (
              <label className="settings-google-reauth">
                Confirm your password before changing linked accounts
                <input
                  autoComplete="current-password"
                  disabled={googleActionBusy}
                  onChange={(event) => setGoogleReauthPassword(event.target.value)}
                  type="password"
                  value={googleReauthPassword}
                />
              </label>
            )}
            {settings.googleLinked && !settings.passwordLoginEnabled && (
              <form
                className="settings-form"
                onSubmit={(submitEvent) => void setPasswordWithGoogle(submitEvent)}
              >
                <p className="settings-help">
                  Confirm with Google, then choose a password for this account.
                  Other sessions will be signed out.
                </p>
                <label>
                  <span>New password</span>
                  <input
                    autoComplete="new-password"
                    maxLength={128}
                    minLength={8}
                    onChange={(event) => setNewPassword(event.target.value)}
                    required
                    type="password"
                    value={newPassword}
                  />
                </label>
                <label>
                  <span>Confirm new password</span>
                  <input
                    autoComplete="new-password"
                    maxLength={128}
                    minLength={8}
                    onChange={(event) => setConfirmNewPassword(event.target.value)}
                    required
                    type="password"
                    value={confirmNewPassword}
                  />
                </label>
                <button
                  className="settings-pill"
                  disabled={googleActionBusy}
                  type="submit"
                >
                  {googleActionBusy ? 'Confirming…' : 'Confirm with Google and set password'}
                </button>
              </form>
            )}
            {googleActionError && (
              <div className="settings-google-error">
                <p role="alert">{googleActionError}</p>
                {!settings.googleLinked && (
                  <button
                    className="settings-pill"
                    disabled={googleActionBusy ||
                      (settings.passwordLoginEnabled && !googleReauthPassword)}
                    onClick={() => void linkGoogleAccount()}
                    type="button"
                  >
                    Retry Google link
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="modal-dialog__actions">
            <button
              className="modal-dialog__button"
              disabled={googleActionBusy}
              onClick={closeGoogleDialog}
              type="button"
            >
              Cancel
            </button>
            {settings.googleLinked ? (
              settings.passwordLoginEnabled && (
                <button
                  aria-label="Unlink Google account"
                  className="modal-dialog__button modal-dialog__button--danger"
                  disabled={googleActionBusy || !googleReauthPassword}
                  onClick={() => void unlinkGoogleAccount()}
                  type="button"
                >
                  {googleActionBusy ? 'Wait…' : 'Unlink'}
                </button>
              )
            ) : (
              <button
                aria-label="Link Google account"
                className="modal-dialog__button modal-dialog__button--primary"
                disabled={googleActionBusy ||
                  (settings.passwordLoginEnabled && !googleReauthPassword)}
                onClick={() => void linkGoogleAccount()}
                type="button"
              >
                {googleActionBusy ? 'Wait…' : 'Link'}
              </button>
            )}
          </div>
        </ModalDialog>
      )}
      {isExportDialogOpen && (
        <ModalDialog
          busy={pendingAction === 'export'}
          describedBy="export-data-body"
          labelledBy="export-data-title"
          onClose={() => {
            if (pendingAction === 'export') return
            setIsExportDialogOpen(false)
            setExportError('')
            setExportPassword('')
          }}
        >
          <h2 className="modal-dialog__title" id="export-data-title">Download my data</h2>
          <div className="modal-dialog__body" id="export-data-body">
            <p>Download a copy of your TheUniGallery data as a JSON file.</p>
            {settings?.passwordLoginEnabled ? (
              <label className="settings-field" htmlFor="export-data-password">
                <span>Password</span>
                <input
                  id="export-data-password"
                  type="password"
                  autoComplete="current-password"
                  value={exportPassword}
                  onChange={(event) => setExportPassword(event.target.value)}
                  disabled={pendingAction === 'export'}
                />
              </label>
            ) : (
              <p>You&apos;ll confirm with Google before your data is downloaded.</p>
            )}
            {exportError && <p className="settings-error" role="alert">{exportError}</p>}
          </div>
          <div className="modal-dialog__actions">
            <button
              className="modal-dialog__button"
              disabled={pendingAction === 'export'}
              onClick={() => {
                setIsExportDialogOpen(false)
                setExportError('')
                setExportPassword('')
              }}
              type="button"
            >
              Cancel
            </button>
            <button
              className="modal-dialog__button modal-dialog__button--primary"
              disabled={pendingAction === 'export' ||
                (Boolean(settings?.passwordLoginEnabled) && !exportPassword.trim())}
              onClick={() => void handleExportSubmit(exportPassword)}
              type="button"
            >
              {pendingAction === 'export' ? 'Preparing download…' : 'Download'}
            </button>
          </div>
        </ModalDialog>
      )}
      {isLogoutConfirmOpen && (
        <LogoutConfirmDialog
          busy={pendingAction === 'logout'}
          onClose={() => setIsLogoutConfirmOpen(false)}
          onConfirm={handleLogout}
        />
      )}
      {isFaceConsentOpen && (
        <FaceMatchConsentDialog
          busy={pendingAction === 'face-match'}
          onAgree={() => void agreeToFaceMatch()}
          onClose={() => setIsFaceConsentOpen(false)}
        />
      )}
      {faceConfirmAction && (
        <ModalDialog
          busy={pendingAction === 'face-match' || pendingAction === 'face-data'}
          describedBy="face-confirm-body"
          labelledBy="face-confirm-title"
          onClose={() => setFaceConfirmAction(null)}
        >
          <h2 className="modal-dialog__title" id="face-confirm-title">
            {faceConfirmAction === 'off'
              ? 'Turn off Visual match?'
              : 'Delete my reference image?'}
          </h2>
          <div className="modal-dialog__body" id="face-confirm-body">
            {faceConfirmAction === 'off' ? (
              <p>
                This turns Visual Match off and deletes your saved reference
                photo and any AI-match results. Your consent record is kept.
              </p>
            ) : (
              <p>
                This deletes your saved reference photo and any AI-match
                results, and turns Find my photos off.
              </p>
            )}
          </div>
          <div className="modal-dialog__actions">
            <button
              className="modal-dialog__button"
              disabled={pendingAction === 'face-match' || pendingAction === 'face-data'}
              onClick={() => setFaceConfirmAction(null)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="modal-dialog__button modal-dialog__button--primary"
              disabled={pendingAction === 'face-match' || pendingAction === 'face-data'}
              onClick={() => void confirmFaceAction()}
              type="button"
            >
              {faceConfirmAction === 'off' ? 'Turn off' : 'Delete face data'}
            </button>
          </div>
        </ModalDialog>
      )}
    </main>
  )
}
