import { BookOpen, CircleHelp, FlaskConical, Hammer, Library, Settings, Shield, Users, X } from 'lucide-react'
import { PageAction } from '../components/PageHeader.jsx'
import { useState, useEffect, useCallback } from 'react'
import { btn } from '../styles.js'
import { slist } from '../supabase.js'
import { buildTickerMessages } from '../narrative.js'
import { useMotionSetting } from '../hooks/useMotionSetting.js'

const TICKER_SPEED = 40  // px/s — raise to go faster
const TICKER_CHAR_PX = 7.5 // estimated px per char at 13px font
const TICKER_SEP = '     ·     '

function HomeTicker() {
  const [text, setText] = useState(null)
  const isScrolling = useMotionSetting().level === 'full'

  useEffect(() => {
    slist().then(r => {
      const msgs = buildTickerMessages(r).sort(() => Math.random() - 0.5)
      setText(msgs.join(TICKER_SEP))
    })
  }, [])

  if (!text) return null

  const textPx = text.length * TICKER_CHAR_PX
  const duration = (textPx / TICKER_SPEED).toFixed(2)

  // A still ticker is read by scrolling it, so a keyboard has to reach it. The key
  // returns it to the start when it begins moving again.
  const still = { tabIndex: 0, role: 'region', 'aria-label': 'Ticker' }
  return (
    <div key={isScrolling} className="ticker-window" {...(!isScrolling && still)} style={{ width: '100%', overflowX: isScrolling ? 'hidden' : 'auto', overflowY: 'hidden', borderRadius: 'var(--border-radius-md)', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', padding: '7px 0' }}>
      <style>{`@keyframes eights-ticker { from { transform: translateX(0) } to { transform: translateX(-50%) } }`}</style>
      <div className="home-ticker" style={{ display: 'inline-flex', whiteSpace: 'nowrap', ...(isScrolling && { willChange: 'transform', animation: `eights-ticker ${duration}s linear infinite` }) }}>
        <span style={{ fontSize: 13, color: 'var(--color-text-secondary)', letterSpacing: '0.01em' }}>{text}{TICKER_SEP}</span>
        {isScrolling && <span aria-hidden="true" style={{ fontSize: 13, color: 'var(--color-text-secondary)', letterSpacing: '0.01em' }}>{text}{TICKER_SEP}</span>}
      </div>
    </div>
  )
}

export default function HomeScreen({ onCreate, onJoin, onChronicles, onArchive, onPlayers, onWorkshop, onSuperHost, onDev, currentUser, onLogin, onLogout, onAdmin, openLobbies, onLobbies, onHelp }) {
  const [kickedNotice, setKickedNotice] = useState(() => {
    try { return JSON.parse(localStorage.getItem('eights_kicked') || 'null') } catch { return null }
  })

  const dismissKick = useCallback(() => {
    localStorage.removeItem('eights_kicked')
    setKickedNotice(null)
  }, [])

  return (
    <div className="home-screen" style={{ minHeight: 'calc(100dvh - 60px)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '1.5rem 1rem 2rem', position: 'relative' }}>
      <PageAction>
        <button className="page-back" data-focus-key="onHelp" onClick={onHelp} title="How to play"><CircleHelp /> Help</button>
        <HomeTicker />
      </PageAction>
      {kickedNotice && (
        <div style={{ marginBottom: '1rem', width: 'calc(100% - 2rem)', maxWidth: 320, display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--color-background-warning)', border: '0.5px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)', zIndex: 10 }}>
          <span style={{ flex: 1, fontSize: 13, color: 'var(--color-text-warning)' }}>
            You were removed from game {kickedNotice.code} by the host.
          </span>
          <button aria-label="Dismiss notice" onClick={dismissKick} style={{ background: 'transparent', border: 'none', fontSize: 16, color: 'var(--color-text-warning)', cursor: 'pointer', padding: '2px 4px', lineHeight: 1, flexShrink: 0 }}><X /></button>
        </div>
      )}
      <div style={{ maxWidth: '100%', textAlign: 'center', marginBottom: '3rem' }}>
        <div style={{ fontSize: 56, marginBottom: '0.5rem' }}>⚔️</div>
        <h1 style={{ fontSize: 40, fontWeight: 500, margin: '0 0 0.5rem', color: 'var(--color-text-primary)', letterSpacing: '-1px' }}>Eights</h1>
        <p style={{ color: 'var(--color-text-secondary)', margin: 0, fontSize: 16 }}>The game of improbable battles</p>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: '100%', maxWidth: 280 }}>
        {openLobbies.length > 0 && (
          <button data-focus-key="onLobbies" onClick={onLobbies} style={{ ...btn('primary'), background: 'var(--color-text-success)', position: 'relative' }}>
            My open lobbies
            <span style={{ position: 'absolute', top: -6, right: -6, minWidth: 18, height: 18, borderRadius: 99, background: 'var(--color-text-danger)', color: '#fff', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>{openLobbies.length}</span>
          </button>
        )}
        <button data-focus-key="onCreate" onClick={onCreate} style={btn('primary')}>Create a room</button>
        <button data-focus-key="onJoin" onClick={onJoin}   style={btn()}>Join a room</button>
        <button data-focus-key="onChronicles" onClick={onChronicles} style={btn('ghost')}><BookOpen /> The Chronicles</button>
        <button data-focus-key="onArchive" onClick={onArchive} style={btn('ghost')}><Library /> The Archive</button>
        <button data-focus-key="onPlayers" onClick={onPlayers} style={btn('ghost')}><Users /> Players</button>
        <button data-focus-key="onWorkshop" onClick={onWorkshop} style={btn('ghost')}><Hammer /> The Workshop</button>
        {currentUser?.is_super_host && (
          <button data-focus-key="onSuperHost" onClick={onSuperHost} style={btn('ghost')}><Shield /> Super Host Tools</button>
        )}
        <div style={{ borderTop: '0.5px solid var(--color-border-tertiary)', paddingTop: 12, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {currentUser ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 14px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)' }}>
              <span style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>⚔ {currentUser.username}</span>
              <button data-focus-key="onLogout" onClick={onLogout} style={{ background: 'transparent', border: 'none', fontSize: 12, color: 'var(--color-text-secondary)', cursor: 'pointer', padding: '8px 10px' }}>Log out</button>
            </div>
          ) : (
            <button data-focus-key="onLogin" onClick={onLogin} style={{ ...btn('ghost'), width: '100%', fontSize: 13 }}>Log in / Register</button>
          )}
          <button data-focus-key="onDev" onClick={onDev} style={{ ...btn('ghost'), width: '100%', fontSize: 13 }}><FlaskConical /> Dev mode — solo test</button>
          <button data-focus-key="onAdmin" onClick={onAdmin} style={{ background: 'transparent', border: 'none', fontSize: 13, color: 'var(--color-text-tertiary)', cursor: 'pointer', padding: '4px', alignSelf: 'center' }}><Settings /> Admin</button>
        </div>
      </div>
    </div>
  )
}
