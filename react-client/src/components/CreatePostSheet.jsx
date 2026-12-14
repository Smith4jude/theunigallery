import { useRef, useState } from 'react'
import { requestJson } from '../lib/api.js'
import { compressPostPhoto } from '../photographerImageCompression.js'
import { photoPresets } from '../lib/photoPresets.js'
import BottomSheet from './BottomSheet.jsx'
import './CreatePostSheet.css'

export default function CreatePostSheet({
  user,
  initialTab = 'photo',
  onClose,
  onCreated,
}) {
  const photoInputRef = useRef(null)
  const [tab, setTab] = useState(initialTab)
  const [photo, setPhoto] = useState('')
  const [caption, setCaption] = useState('')
  const [presetId, setPresetId] = useState('golden-hour')
  const [visibility, setVisibility] = useState('public')
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState(['', ''])
  const [closesAt, setClosesAt] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  async function handlePhotoChange(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setError('')
    try {
      setPhoto(await compressPostPhoto(file))
    } catch (photoError) {
      setError(photoError instanceof Error
        ? photoError.message
        : 'Choose a JPG, PNG, or WebP photo.')
    }
  }

  async function submitPhoto(event) {
    event.preventDefault()
    if (!photo || isSaving) {
      if (!photo) setError('Upload your own photo before posting.')
      return
    }
    if (user?.emailVerified !== true) {
      setError('Verify your email before posting.')
      return
    }

    setError('')
    setIsSaving(true)
    try {
      const result = await requestJson('/api/posts', {
        method: 'POST',
        body: JSON.stringify({
          photo,
          caption: caption.trim(),
          preset: presetId,
          visibility: user?.activeIdentity?.type === 'creator' ? visibility : 'public',
        }),
      })
      if (!result?.ok || !result.post?.id) {
        throw new Error('The server returned an invalid post response.')
      }
      onCreated()
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Your post could not be saved.')
    } finally {
      setIsSaving(false)
    }
  }

  async function submitPoll(event) {
    event.preventDefault()
    if (isSaving || user?.emailVerified !== true) {
      if (user?.emailVerified !== true) setError('Verify your email before creating a poll.')
      return
    }

    setError('')
    setIsSaving(true)
    try {
      const result = await requestJson('/api/polls', {
        method: 'POST',
        body: JSON.stringify({
          question: question.trim(),
          options: options.map((option) => option.trim()),
          closesAt: new Date(closesAt).toISOString(),
        }),
      })
      if (!result?.ok || !Number.isSafeInteger(result.pollId)) {
        throw new Error('The server returned an invalid poll response.')
      }
      onCreated()
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Your poll could not be created.')
    } finally {
      setIsSaving(false)
    }
  }

  async function submitEvent(event) {
    event.preventDefault()
    setError('')
    setIsSaving(true)
    try {
      const formData = new FormData(event.currentTarget)
      const startsAt = new Date(String(formData.get('startsAt'))).toISOString()
      await requestJson('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          title: String(formData.get('title') || ''),
          details: String(formData.get('details') || ''),
          venue: String(formData.get('venue') || ''),
          startsAt,
        }),
      })
      onCreated()
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Could not create the event.')
    } finally {
      setIsSaving(false)
    }
  }

  const selectedPreset = photoPresets.find((preset) => preset.id === presetId)

  return (
    <BottomSheet
      className="create-post-sheet"
      eyebrow="MAKE SOMETHING"
      onClose={onClose}
      title="Create"
    >
      <div className="create-post-sheet__tabs" role="tablist" aria-label="Create type">
        <button
          aria-selected={tab === 'photo'}
          className={tab === 'photo' ? 'is-active' : ''}
          onClick={() => {
            setTab('photo')
            setError('')
          }}
          role="tab"
          type="button"
        >Photo + Preset</button>
        <button
          aria-selected={tab === 'poll'}
          className={tab === 'poll' ? 'is-active' : ''}
          onClick={() => {
            setTab('poll')
            setError('')
          }}
          role="tab"
          type="button"
        >Single-Choice Poll</button>
        <button
          aria-selected={tab === 'event'}
          className={tab === 'event' ? 'is-active' : ''}
          onClick={() => {
            setTab('event')
            setError('')
          }}
          role="tab"
          type="button"
        >Event</button>
      </div>

      {tab === 'photo' ? (
        <form className="create-post-form" onSubmit={(event) => void submitPhoto(event)}>
          <div className="create-post-form__preview">
            {photo ? (
              <img src={photo} alt="Your uploaded post preview" style={{ filter: selectedPreset?.filter }} />
            ) : (
              <div>
                <span aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </span>
                <strong>Your photo goes here</strong>
                <small>Choose an image from your device</small>
              </div>
            )}
            <button
              className="create-post-form__choose-photo"
              onClick={() => photoInputRef.current?.click()}
              type="button"
            >{photo ? 'CHANGE PHOTO' : 'UPLOAD PHOTO'}</button>
            <input
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(event) => void handlePhotoChange(event)}
              ref={photoInputRef}
              type="file"
            />
          </div>
          <fieldset className="create-post-form__presets">
            <legend>Choose a preset</legend>
            <div>
              {photoPresets.map((preset) => (
                <button
                  aria-pressed={presetId === preset.id}
                  className={presetId === preset.id ? 'is-active' : ''}
                  key={preset.id}
                  onClick={() => setPresetId(preset.id)}
                  type="button"
                >{preset.label}</button>
              ))}
            </div>
          </fieldset>
          {user?.activeIdentity?.type === 'creator' && (
            <label>
              Who can see this photo?
              <select
                aria-label="Who can see this photo?"
                onChange={(event) => setVisibility(event.target.value)}
                value={visibility}
              >
                <option value="public">Everyone (public gallery)</option>
                <option value="paired">Only my paired student</option>
              </select>
            </label>
          )}
          <label>
            Caption
            <textarea
              maxLength={280}
              onChange={(event) => setCaption(event.target.value)}
              placeholder="Add a caption…"
              rows={2}
              value={caption}
            />
          </label>
          {error && <p className="create-post-sheet__error" role="alert">{error}</p>}
          <button className="create-post-sheet__submit" disabled={!photo || isSaving} type="submit">
            {isSaving ? 'POSTING…' : 'SHARE PHOTO'}
          </button>
        </form>
      ) : tab === 'poll' ? (
        <form className="create-post-form" onSubmit={(event) => void submitPoll(event)}>
          <label>
            Your question
            <input
              maxLength={280}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask your campus community…"
              required
              value={question}
            />
          </label>
          {options.map((option, index) => (
            <label key={index}>
              Option {index + 1}
              <input
                maxLength={100}
                onChange={(event) => setOptions((current) =>
                  current.map((value, optionIndex) =>
                    optionIndex === index ? event.target.value : value))}
                required={index < 2}
                value={option}
              />
            </label>
          ))}
          <div className="create-post-form__option-actions">
            <button
              disabled={options.length >= 6 || isSaving}
              onClick={() => setOptions((current) => [...current, ''])}
              type="button"
            >ADD OPTION</button>
            {options.length > 2 && (
              <button
                disabled={isSaving}
                onClick={() => setOptions((current) => current.slice(0, -1))}
                type="button"
              >REMOVE OPTION</button>
            )}
          </div>
          <label>
            Voting closes
            <input
              onChange={(event) => setClosesAt(event.target.value)}
              required
              type="datetime-local"
              value={closesAt}
            />
          </label>
          {error && <p className="create-post-sheet__error" role="alert">{error}</p>}
          <button className="create-post-sheet__submit" disabled={isSaving} type="submit">
            {isSaving ? 'POSTING…' : 'POST POLL'}
          </button>
        </form>
      ) : (
        <form className="create-post-form" onSubmit={(event) => void submitEvent(event)}>
          <label>
            Title
            <input maxLength="120" name="title" required />
          </label>
          <label>
            Details
            <textarea maxLength="1000" name="details" rows="3" />
          </label>
          <label>
            Date and time
            <input name="startsAt" required type="datetime-local" />
          </label>
          <label>
            Venue
            <input maxLength="160" name="venue" required />
          </label>
          {error && <p className="create-post-sheet__error" role="alert">{error}</p>}
          <button className="create-post-sheet__submit" disabled={isSaving} type="submit">
            {isSaving ? 'POSTING…' : 'POST EVENT'}
          </button>
        </form>
      )}
    </BottomSheet>
  )
}
