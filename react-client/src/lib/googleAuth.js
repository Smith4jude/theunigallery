import { requestJson } from './api.js'

let googleScriptPromise

// TODO(android): Replace the browser popup with native Google Sign-In; keep server verification.
function loadGoogleIdentityServices() {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google)
  if (googleScriptPromise) return googleScriptPromise

  googleScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.defer = true
    script.onload = () => {
      if (window.google?.accounts?.oauth2) {
        resolve(window.google)
      } else {
        googleScriptPromise = null
        reject(new Error('Google sign-in did not load. Select Retry to try again.'))
      }
    }
    script.onerror = () => {
      googleScriptPromise = null
      reject(new Error('Google sign-in could not load. Select Retry to try again.'))
    }
    document.head.append(script)
  })

  return googleScriptPromise
}

export async function requestGoogleAuthorizationCode(purpose) {
  const { clientId, state } = await requestJson('/api/auth/google/start', {
    method: 'POST',
    body: JSON.stringify({ purpose }),
  })
  const google = await loadGoogleIdentityServices()

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      callback(value)
    }
    const timeout = setTimeout(() => {
      finish(reject, new Error('Google sign-in was not completed. Select Retry to try again.'))
    }, 90_000)

    try {
      const client = google.accounts.oauth2.initCodeClient({
        client_id: clientId,
        scope: 'openid email profile',
        ux_mode: 'popup',
        ...(purpose === 'unlink' || purpose === 'delete' ? { prompt: 'select_account' } : {}),
        state,
        callback: (response) => {
          if (response?.error || typeof response?.code !== 'string' ||
              response.state !== state) {
            finish(reject, new Error('Google sign-in could not be verified. Select Retry to try again.'))
            return
          }
          finish(resolve, { code: response.code, state })
        },
        error_callback: (error) => {
          const message = error?.type === 'popup_closed'
            ? 'Google sign-in popup was closed. Select Retry to try again.'
            : 'Google sign-in was interrupted. Select Retry to try again.'
          finish(reject, new Error(message))
        },
      })
      client.requestCode()
    } catch {
      finish(reject, new Error('Google sign-in could not start. Select Retry to try again.'))
    }
  })
}

export function completeGoogleAuthorization({ code, state, ...options }) {
  return requestJson('/api/auth/google/complete', {
    method: 'POST',
    body: JSON.stringify({ code, state, ...options }),
  })
}
