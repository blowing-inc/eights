import { StrictMode, Component, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
// Shared round styles stay global, because records and bracket screens use them without the table screens.
import './components/RoundRecord.css'
import './components/Round.css'
import App, { recoveryLink } from './App.jsx'
import { supabase } from './supabase.js'
import { createIdentityService } from './identity.js'
import { useStillPage } from './hooks/useMotionSetting.js'

const identity = createIdentityService(supabase, window.localStorage)
let initialIdentityRequest
let ignoreRecoveryLink = false

function startIdentity() {
  if (!initialIdentityRequest) {
    initialIdentityRequest = (async () => {
      const actor = await identity.start()
      if (!recoveryLink || ignoreRecoveryLink) return actor
      if (actor.username) throw new Error('Log out before using a guest rejoin link.')
      return identity.recover(recoveryLink.roomId, recoveryLink.token)
    })().catch(error => { initialIdentityRequest = null; throw error })
  }
  return initialIdentityRequest
}

function SessionBootstrap() {
  const [actor, setActor] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useStillPage()
  useEffect(() => {
    let active = true
    startIdentity().then(value => { if (active) setActor(value) }).catch(reason => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [attempt])
  if (error) return <div role="alert" style={{ padding: 24 }}><p>Could not start your session: {error}</p><button onClick={() => { setError(''); setAttempt(value => value + 1) }}>Try again</button>{recoveryLink && <button onClick={() => { ignoreRecoveryLink = true; setError(''); setAttempt(value => value + 1) }}>Continue without rejoining</button>}</div>
  if (!actor) return <p className="page-status" role="status">Connecting to Eights…</p>
  return <App initialActor={actor} identity={identity} />
}

function SaveFailureNotice() {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const show = () => setFailed(true)
    window.addEventListener('eights:room-save-failed', show)
    return () => window.removeEventListener('eights:room-save-failed', show)
  }, [])
  if (!failed) return null
  return (
    // Sticky keeps the notice in view and leaves room to scroll the last controls clear of it.
    <div role="alert" style={{ position: 'sticky', bottom: 12, margin: 12, zIndex: 10000, padding: 16, background: '#782d2d', color: '#fff', borderRadius: 8 }}>
      <p>Could not confirm the save. Check your connection and the latest game state before retrying. Copy any unsaved text before reloading.</p>
      <button onClick={() => window.location.reload()}>Reload game</button>
      <button onClick={() => setFailed(false)} style={{ marginLeft: 8 }}>Dismiss</button>
    </div>
  )
}

class ErrorBoundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '2rem', fontFamily: 'system-ui, sans-serif', textAlign: 'center', gap: 16 }}>
        <div style={{ fontSize: 36 }}>⚔️</div>
        <h2 style={{ fontSize: 20, fontWeight: 500, margin: 0 }}>Something went wrong</h2>
        <p style={{ fontSize: 14, color: '#888', margin: 0, maxWidth: 300 }}>{this.state.error?.message || 'An unexpected error occurred.'}</p>
        <button onClick={() => window.location.reload()} style={{ marginTop: 8, padding: '10px 24px', borderRadius: 8, border: 'none', background: '#378ADD', color: '#fff', fontSize: 15, cursor: 'pointer', fontFamily: 'inherit' }}>
          Reload app
        </button>
      </div>
    )
  }
}

const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      {configured ? <><SessionBootstrap /><SaveFailureNotice /></> : (
        <div role="alert" style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
          <h1>Setup needed</h1>
          <p>Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before starting Eights.</p>
        </div>
      )}
    </ErrorBoundary>
  </StrictMode>,
)
