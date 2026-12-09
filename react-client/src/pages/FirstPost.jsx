import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Brand from '../components/Brand.jsx'
import EmailVerificationNotice from '../components/EmailVerificationNotice.jsx'
import { useAuth } from '../context/useAuth.js'
import { capturePostPhoto, compressPostPhoto } from '../photographerImageCompression.js'
import './FirstPost.css'

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')

function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop())
}

function releaseStream(streamRef, videoRef) {
  stopStream(streamRef.current)
  streamRef.current = null
  if (videoRef.current) videoRef.current.srcObject = null
}

function keepCaptionVisible(captionRef) {
  const field = captionRef.current
  const screen = field?.closest('.first-post')
  if (!field || !screen) return

  const fieldBounds = field.getBoundingClientRect()
  const visibleHeight = window.visualViewport?.height || window.innerHeight
  const visibleBottom = visibleHeight - 12
  if (fieldBounds.bottom > visibleBottom) {
    screen.scrollTop += fieldBounds.bottom - visibleBottom
  } else if (fieldBounds.top < 12) {
    screen.scrollTop -= 12 - fieldBounds.top
  }
}

function cameraFailureMessage(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Camera permission was denied. Allow camera access in browser settings, or choose from your gallery.'
  }
  if (error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError') {
    return 'No camera was found. You can still choose a photo from your gallery.'
  }
  return 'The camera could not start. Try again or choose a photo from your gallery.'
}

export default function FirstPost() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const photoInputRef = useRef(null)
  const videoRef = useRef(null)
  const captionRef = useRef(null)
  const streamRef = useRef(null)
  const mountedRef = useRef(true)
  const [mode, setMode] = useState('camera')
  const [cameraState, setCameraState] = useState('idle')
  const [postPhoto, setPostPhoto] = useState('')
  const [caption, setCaption] = useState('')
  const [error, setError] = useState('')
  const [retryAction, setRetryAction] = useState(null)
  const [isPosting, setIsPosting] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopStream(streamRef.current)
      streamRef.current = null
    }
  }, [])

  useEffect(() => {
    const video = videoRef.current
    const stream = streamRef.current
    if (mode !== 'camera' || cameraState !== 'starting' || !video || !stream) return undefined

    video.srcObject = stream
    video.play().catch(() => {
      if (!mountedRef.current || mode !== 'camera') return
      releaseStream(streamRef, videoRef)
      setCameraState('unavailable')
      setError('The camera preview could not start. Try again or choose a photo from your gallery.')
      setRetryAction('camera')
    })

    return () => {
      if (video.srcObject === stream) video.srcObject = null
    }
  }, [cameraState, mode])

  useEffect(() => {
    const viewport = window.visualViewport
    const onViewportChange = () => {
      const visibleHeight = viewport?.height || window.innerHeight
      document.documentElement.style.setProperty(
        '--first-post-viewport-height',
        `${visibleHeight}px`
      )
      if (document.activeElement === captionRef.current) keepCaptionVisible(captionRef)
    }
    onViewportChange()
    viewport?.addEventListener('resize', onViewportChange)
    window.addEventListener('resize', onViewportChange)
    return () => {
      viewport?.removeEventListener('resize', onViewportChange)
      window.removeEventListener('resize', onViewportChange)
      document.documentElement.style.removeProperty('--first-post-viewport-height')
    }
  }, [])

  function showError(message, action) {
    setError(message)
    setRetryAction(action)
  }

  function clearError() {
    setError('')
    setRetryAction(null)
  }

  async function startCamera() {
    clearError()
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('unavailable')
      showError('This browser does not support camera access. Choose a photo from your gallery.', 'camera')
      return
    }

    setCameraState('requesting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'user' } },
      })
      if (!mountedRef.current) {
        stopStream(stream)
        return
      }
      releaseStream(streamRef, videoRef)
      streamRef.current = stream
      setCameraState('starting')
    } catch (cameraError) {
      if (!mountedRef.current) return
      setCameraState('unavailable')
      showError(cameraFailureMessage(cameraError), 'camera')
    }
  }

  function handleVideoReady() {
    if (videoRef.current?.videoWidth > 0) {
      setCameraState('ready')
      clearError()
    }
  }

  function handleCapture() {
    const video = videoRef.current
    if (!video || cameraState !== 'ready') return

    try {
      setPostPhoto(capturePostPhoto(video))
      setMode('review')
      setCameraState('idle')
      clearError()
      releaseStream(streamRef, videoRef)
    } catch {
      showError('The photo could not be captured. Try again or choose a photo from your gallery.', 'camera')
    }
  }

  async function handlePhotoChange(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    clearError()
    try {
      const photo = await compressPostPhoto(file)
      setPostPhoto(photo)
      setMode('review')
      setCameraState('idle')
      releaseStream(streamRef, videoRef)
    } catch (photoError) {
      showError(
        photoError instanceof Error
          ? photoError.message
          : 'The selected photo could not be prepared. Choose a JPG, PNG, or WebP photo.',
        'gallery'
      )
    }
  }

  async function handlePost() {
    if (!postPhoto || isPosting) return
    if (user?.emailVerified !== true) {
      showError('Verify your email before posting.')
      return
    }

    clearError()
    setIsPosting(true)
    let failureRetryAction = 'post'
    try {
      const response = await fetch(`${API_BASE}/api/posts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photo: postPhoto, caption: caption.trim() }),
      })

      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (response.status === 413) {
        failureRetryAction = 'gallery'
        throw new Error('Photo is too large. Choose a photo no larger than 10 MB.')
      }
      if (response.status === 415) {
        failureRetryAction = 'gallery'
        throw new Error('Unsupported photo type. Choose a JPG, PNG, or WebP photo.')
      }
      if (response.status === 429) {
        throw new Error(data?.error || 'Too many requests. Please wait a moment and try again.')
      }
      if (!response.ok) {
        const message = response.status >= 500
          ? 'The server could not save your post. Your photo and caption are still here.'
          : data?.error || 'Your post could not be saved. Your photo and caption are still here.'
        throw new Error(message)
      }
      if (!data?.ok || !data.post?.id) {
        throw new Error('The server returned an invalid response. Your photo and caption are still here.')
      }

      releaseStream(streamRef, videoRef)
      navigate('/home', { replace: true })
    } catch (postError) {
      showError(
        postError instanceof TypeError
          ? 'You may be offline or the server cannot be reached. Check your connection and try again.'
          : postError instanceof Error
            ? postError.message
            : 'Your post could not be saved. Your photo and caption are still here.',
        failureRetryAction
      )
    } finally {
      setIsPosting(false)
    }
  }

  function handleRetry() {
    if (retryAction === 'post') {
      void handlePost()
    } else if (retryAction === 'camera') {
      void startCamera()
    } else {
      photoInputRef.current?.click()
    }
  }

  function handleSkip() {
    releaseStream(streamRef, videoRef)
    navigate('/home', { replace: true })
  }

  function handleRetake() {
    releaseStream(streamRef, videoRef)
    setCameraState('idle')
    setMode('camera')
    clearError()
  }

  const cameraMessage = {
    idle: 'We use your camera to capture this post. Your photo is shared only after you tap Post.',
    requesting: 'Waiting for camera permission…',
    starting: 'Starting camera preview…',
    ready: 'Camera ready. Tap the shutter to take your photo.',
    unavailable: 'Camera is unavailable. Choose a photo from your gallery or try again.',
  }[cameraState]
  const activeIdentity = user?.activeIdentity
  const authorName = activeIdentity?.type === 'creator'
    ? user.creatorProfile?.businessName || activeIdentity.businessName || 'Creator'
    : activeIdentity?.name || user?.username || 'Student'
  const authorPhoto = activeIdentity?.type === 'creator'
    ? user.creatorProfile?.profilePhotoUrl || activeIdentity.profilePhotoUrl
    : activeIdentity?.photoUrl

  return (
    <main className={`first-post first-post--${mode}`}>
      <Brand />
      <header className="first-post__header">
        <div className="first-post__top-row">
          <h1>FIRST POST</h1>
          <button
            className="first-post__skip"
            disabled={isPosting}
            onClick={handleSkip}
            type="button"
          >
            Skip for now
          </button>
        </div>
        <p className="first-post__subtitle">Share your first photo so people can find you.</p>
      </header>
      <div className="first-post__identity" aria-label={`Posting as ${authorName}`}>
        {authorPhoto
          ? <img src={authorPhoto} alt="" />
          : <span aria-hidden="true">{authorName.trim().charAt(0).toUpperCase()}</span>}
        <p><small>POSTING AS</small><strong>{authorName}</strong></p>
        <span className="first-post__identity-type">
          {activeIdentity?.type === 'creator' ? 'CREATOR' : 'PERSONAL'}
        </span>
      </div>
      {user?.needsEmailVerification && (
        <EmailVerificationNotice email={user.email} />
      )}

      {mode === 'camera' ? (
        <>
          <section className="first-post__camera-stage" aria-label="First post camera">
            <div className="first-post__camera-frame">
              {cameraState === 'starting' || cameraState === 'ready' ? (
                <video
                  ref={videoRef}
                  autoPlay
                  muted
                  onLoadedMetadata={handleVideoReady}
                  playsInline
                  aria-label="Live camera preview"
                />
              ) : (
                <div className="first-post__placeholder">
                  <div className="first-post__placeholder-ring">
                    <svg aria-hidden="true" viewBox="0 0 100 100">
                      <circle cx="50" cy="35" r="18" fill="currentColor" />
                      <path d="M15 88c2-21 15-33 35-33s33 12 35 33H15Z" fill="currentColor" />
                    </svg>
                  </div>
                </div>
              )}
            </div>
            <p
              className="first-post__camera-message"
              id="first-post-camera-message"
              role="status"
            >
              {cameraMessage}
            </p>
            {cameraState === 'idle' && (
              <button
                className="first-post__enable-camera"
                onClick={() => void startCamera()}
                type="button"
              >
                Enable camera
              </button>
            )}
            {postPhoto && (
              <button
                className="first-post__return"
                onClick={() => setMode('review')}
                type="button"
              >
                Return to photo review
              </button>
            )}
          </section>

          <footer className="first-post__camera-actions">
            {error && (
              <div className="first-post__error" role="alert">
                <p>{error}</p>
                <button onClick={handleRetry} type="button">Try again</button>
              </div>
            )}
            <div className="first-post__capture-row">
              <button
                aria-describedby="first-post-camera-message"
                aria-label="Take photo"
                className="first-post__shutter"
                disabled={cameraState !== 'ready' || isPosting}
                onClick={handleCapture}
                type="button"
              >
                <span />
              </button>
              <button
                className="first-post__gallery"
                disabled={isPosting}
                onClick={() => photoInputRef.current?.click()}
                type="button"
              >
                Choose from gallery
              </button>
            </div>
            <input
              ref={photoInputRef}
              accept="image/jpeg,image/png,image/webp"
              className="first-post__file-input"
              onChange={handlePhotoChange}
              tabIndex="-1"
              type="file"
            />
          </footer>
        </>
      ) : (
        <>
          <section className="first-post__review" aria-label="Review your first post">
            <img className="first-post__review-photo" src={postPhoto} alt="Preview of your first post" />
            <label className="first-post__caption-label" htmlFor="first-post-caption">
              Caption <span>(optional)</span>
            </label>
            <textarea
              ref={captionRef}
              id="first-post-caption"
              maxLength={280}
              onChange={(event) => setCaption(event.currentTarget.value)}
              onFocus={() => {
                requestAnimationFrame(() => keepCaptionVisible(captionRef))
                window.setTimeout(() => keepCaptionVisible(captionRef), 100)
              }}
              placeholder="Add a caption"
              rows={3}
              value={caption}
            />
            <p className="first-post__counter" aria-live="polite">{caption.length}/280</p>
          </section>
          <footer className="first-post__review-actions">
            {error && (
              <div className="first-post__error" role="alert">
                <p>{error}</p>
                <button disabled={isPosting} onClick={handleRetry} type="button">Try again</button>
              </div>
            )}
            <div className="first-post__review-buttons">
              <button
                className="first-post__retake"
                disabled={isPosting}
                onClick={handleRetake}
                type="button"
              >
                Retake
              </button>
              <button
                aria-busy={isPosting}
                className="first-post__post"
                disabled={!postPhoto || isPosting || user?.emailVerified !== true}
                onClick={() => void handlePost()}
                type="button"
              >
                {isPosting
                  ? 'Posting…'
                  : user?.emailVerified !== true
                    ? 'Verify email to post'
                    : 'Post'}
              </button>
            </div>
          </footer>
        </>
      )}
    </main>
  )
}
