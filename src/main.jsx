import { StrictMode, Component, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

function SaveFailureNotice() {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const show = () => setFailed(true)
    window.addEventListener('eights:room-save-failed', show)
    return () => window.removeEventListener('eights:room-save-failed', show)
  }, [])
  if (!failed) return null
  return (
    <div role="alert" style={{ position: 'fixed', bottom: 12, left: 12, right: 12, zIndex: 10000, padding: 16, background: '#782d2d', color: '#fff', borderRadius: 8 }}>
      <p>Your last game change was not saved. Check your connection, then reload the game before trying again.</p>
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
      {configured ? <><App /><SaveFailureNotice /></> : (
        <div role="alert" style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
          <h1>Setup needed</h1>
          <p>Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before starting Eights.</p>
        </div>
      )}
    </ErrorBoundary>
  </StrictMode>,
)
