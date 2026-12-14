import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import Avatar from '../components/Avatar.jsx'
import { getErrorMessage, requestJson } from '../lib/api.js'
import { useAuth } from '../context/useAuth.js'
import './PairClaim.css'

export default function PairClaim({ mode = 'token' } = {}) {
  const { token, pairingId: pairingIdParam } = useParams()
  const navigate = useNavigate()
  const { user, loading: authLoading } = useAuth()
  const [preview, setPreview] = useState(null)
  const [creator, setCreator] = useState(null)
  const [photos, setPhotos] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')

  async function loadPhotos(pairingId) {
    try {
      const data = await requestJson(`/api/pair/${pairingId}/photos`)
      setPhotos(Array.isArray(data.posts) ? data.posts : [])
      if (data.creator) setCreator(data.creator)
    } catch (loadError) {
      setError(getErrorMessage(loadError, 'Could not load shared photos.'))
    }
  }

  async function claim(payload) {
    setError('')
    setBusy(true)
    try {
      const data = await requestJson('/api/pair/claim', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      if (data.creator) setCreator(data.creator)
      setPreview((current) => (current
        ? { ...current, status: 'claimed', claimedByMe: true }
        : current))
      await loadPhotos(data.pairingId)
    } catch (claimError) {
      setError(getErrorMessage(claimError, 'Could not connect.'))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (mode !== 'byId' || !pairingIdParam) return undefined
    let active = true
    const pairingId = Number(pairingIdParam)
    requestJson(`/api/pair/${pairingId}/photos`)
      .then((data) => {
        if (!active) return
        setPreview({ status: 'claimed', claimedByMe: true, pairingId })
        if (data.creator) setCreator(data.creator)
        setPhotos(Array.isArray(data.posts) ? data.posts : [])
      })
      .catch((loadError) => {
        if (active) {
          setError(getErrorMessage(loadError, 'Could not load shared photos.'))
        }
      })
    return () => { active = false }
  }, [mode, pairingIdParam])

  useEffect(() => {
    if (!token) return undefined
    let active = true
    requestJson(`/api/pair/${encodeURIComponent(token)}/preview`)
      .then((data) => {
        if (!active) return
        setPreview(data)
        if (data.creator) setCreator(data.creator)
        if (data.claimedByMe) void loadPhotos(data.pairingId)
      })
      .catch((loadError) => {
        if (active) {
          setError(getErrorMessage(loadError, 'That QR link was not found.'))
        }
      })
    return () => { active = false }
  }, [token])

  // After logging in with a saved code, claim it automatically.
  useEffect(() => {
    if (!user || token) return undefined
    const savedCode = window.localStorage.getItem('pendingPairCode')
    if (!savedCode) return undefined
    window.localStorage.removeItem('pendingPairCode')
    const timer = window.setTimeout(() => { void claim({ code: savedCode }) }, 0)
    return () => window.clearTimeout(timer)
  }, [user, token])

  function connectWithLogin() {
    if (token) window.localStorage.setItem('pendingPairToken', token)
    navigate('/login')
  }

  async function submitCode(event) {
    event.preventDefault()
    const trimmed = code.trim()
    if (trimmed.length !== 6) return
    if (!user) {
      window.localStorage.setItem('pendingPairCode', trimmed)
      navigate('/login')
      return
    }
    await claim({ code: trimmed })
  }

  const creatorName = creator?.businessName || 'Creator'

  return (
    <main className="pair-screen">
      <div className="pair-shell">
        <button
          aria-label="Back to home"
          className="pair-back"
          onClick={() => navigate('/home')}
          type="button"
        >
          ‹ Back
        </button>

        {error && (
          <p className="pair-error" role="alert">{error}</p>
        )}

        {token && !preview && !error && (
          <p className="pair-muted">Loading…</p>
        )}

        {creator && (
          <section className="pair-card" aria-label={`Connect with ${creatorName}`}>
            <div className="pair-creator-head">
              <Avatar
                className="pair-avatar"
                identity={{
                  businessName: creator.businessName,
                  name: creator.businessName,
                  photoUrl: creator.photoUrl || undefined,
                }}
                name={creatorName}
                role="creator"
              />
              <div>
                <h1>{creatorName}</h1>
                <p className="pair-muted">
                  {creator.category || 'Creator'}
                  {creator.username ? ` · @${creator.username}` : ''}
                </p>
              </div>
            </div>

            {preview?.status === 'waiting' && user && (
              <button
                className="pair-primary"
                disabled={busy}
                onClick={() => void claim({ token })}
                type="button"
              >
                {busy ? 'Connecting…' : `Connect with ${creatorName}`}
              </button>
            )}
            {preview?.status === 'waiting' && !user && !authLoading && (
              <>
                <p className="pair-muted">
                  Log in to connect — only you will see the photos this creator
                  shares with you.
                </p>
                <button
                  className="pair-primary"
                  onClick={connectWithLogin}
                  type="button"
                >
                  Log in to connect
                </button>
              </>
            )}
            {preview?.status === 'claimed' && preview.claimedByMe && (
              <p className="pair-connected">
                You're connected. Photos shared only with you appear below.
              </p>
            )}
            {preview?.status === 'claimed' && !preview.claimedByMe && (
              <p className="pair-muted">
                This QR code has already been used by another student.
              </p>
            )}
            {preview?.status === 'expired' && (
              <p className="pair-muted">
                This QR code has expired. Ask the creator for a new one.
              </p>
            )}
            {preview?.status === 'revoked' && (
              <p className="pair-muted">
                This QR code was cancelled by the creator.
              </p>
            )}
          </section>
        )}

        {photos && (
          <section className="pair-card" aria-label="Photos shared with you">
            <h2>Shared with you</h2>
            {photos.length === 0 ? (
              <p className="pair-muted">
                No photos shared with you yet. When {creatorName} shares a photo
                as "Only my paired student", it appears here.
              </p>
            ) : (
              <div className="pair-photos">
                {photos.map((photo) => (
                  <img
                    alt={photo.caption || 'Shared photo'}
                    key={photo.id}
                    src={photo.photoUrl}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {!token && mode !== 'byId' && !photos && (
          <section className="pair-card" aria-label="Connect with a code">
            <h2>Have a code?</h2>
            <p className="pair-muted">
              Enter the 6-digit code from a creator to connect.
            </p>
            <form className="pair-code-form" onSubmit={(event) => void submitCode(event)}>
              <label className="sr-only" htmlFor="pair-code-input">
                6-digit pairing code
              </label>
              <input
                autoComplete="one-time-code"
                id="pair-code-input"
                inputMode="numeric"
                maxLength={6}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                value={code}
              />
              <button disabled={busy || code.length !== 6} type="submit">
                {busy ? 'Connecting…' : 'Connect'}
              </button>
            </form>
          </section>
        )}
      </div>
    </main>
  )
}
