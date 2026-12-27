import './HomeScreen.css'
import { BookOpen, ChevronRight, CircleHelp, FlaskConical, Hammer, Library, Settings, Shield, Users, X } from 'lucide-react'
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
    <div key={isScrolling} className="ticker-window" {...(!isScrolling && still)} style={{ width: '100%', overflowX: isScrolling ? 'hidden' : 'auto', overflowY: 'hidden', borderRadius: 'var(--border-radius-md)', background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', padding: '7px 0', maskImage: 'linear-gradient(90deg, transparent, #000 24px calc(100% - 24px), transparent)' }}>
      <style>{`@keyframes eights-ticker { from { transform: translateX(0) } to { transform: translateX(-50%) } }`}</style>
      <div className="home-ticker" style={{ display: 'inline-flex', whiteSpace: 'nowrap', ...(isScrolling && { willChange: 'transform', animation: `eights-ticker ${duration}s linear infinite` }) }}>
        <span style={{ fontSize: 13, color: 'var(--color-text-secondary)', letterSpacing: '0.01em' }}>{text}{TICKER_SEP}</span>
        {isScrolling && <span aria-hidden="true" style={{ fontSize: 13, color: 'var(--color-text-secondary)', letterSpacing: '0.01em' }}>{text}{TICKER_SEP}</span>}
      </div>
    </div>
  )
}

export default function HomeScreen({ onCreate, onJoin, onChronicles, onArchive, onPlayers, onWorkshop, onSuperHost, onDev, currentUser, onLogin, onAdmin, openLobbies, onLobbies, onHelp }) {
  const [kickedNotice, setKickedNotice] = useState(() => {
    try { return JSON.parse(localStorage.getItem('eights_kicked') || 'null') } catch { return null }
  })

  const dismissKick = useCallback(() => {
    localStorage.removeItem('eights_kicked')
    setKickedNotice(null)
  }, [])

  const places = [
    { key: 'onChronicles', onClick: onChronicles, icon: <BookOpen />, name: 'The Chronicles', about: 'Every game, round by round' },
    { key: 'onArchive', onClick: onArchive, icon: <Library />, name: 'The Archive', about: 'The Cast, groups and arenas' },
    { key: 'onPlayers', onClick: onPlayers, icon: <Users />, name: 'Players', about: 'Who plays, and who they invented' },
    { key: 'onWorkshop', onClick: onWorkshop, icon: <Hammer />, name: 'The Workshop', about: 'Build your side before the game' },
    currentUser?.is_super_host && { key: 'onSuperHost', onClick: onSuperHost, icon: <Shield />, name: 'Super Host Tools', about: 'Tidy tags across every record' },
  ].filter(Boolean)

  return (
    <div className="home-screen">
      <PageAction>
        <button className="page-back" data-focus-key="onHelp" onClick={onHelp} title="How to play"><CircleHelp /> Help</button>
        <HomeTicker />
      </PageAction>
      {kickedNotice && (
        <div className="home-notice" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--color-background-warning)', border: '1px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)' }}>
          <span style={{ flex: 1, fontSize: 13, color: 'var(--color-text-warning)' }}>
            You were removed from game {kickedNotice.code} by the host.
          </span>
          <button aria-label="Dismiss notice" onClick={dismissKick} style={{ background: 'transparent', border: 'none', fontSize: 16, color: 'var(--color-text-warning)', cursor: 'pointer', padding: '2px 4px', lineHeight: 1, flexShrink: 0 }}><X /></button>
        </div>
      )}
      <div style={{ display: 'grid', gap: 'var(--space-6)' }}>
        <div className="home-title">
          <span>⚔️</span>
          <h1>Eights</h1>
          <p>The game of improbable battles</p>
        </div>
        <div className="home-play">
          {openLobbies.length > 0 && (
            <button className="home-lobbies" data-focus-key="onLobbies" onClick={onLobbies}>
              <span className="home-count">{openLobbies.length}</span>
              <span className="home-label"><strong>My open lobbies</strong><span>Pick up where you left off</span></span>
              <ChevronRight />
            </button>
          )}
          <button className="home-start" data-focus-key="onCreate" onClick={onCreate} style={btn('primary')}>Create a room</button>
          <button className="home-start" data-focus-key="onJoin" onClick={onJoin} style={btn()}>Join a room</button>
          {!currentUser && (
            <button data-focus-key="onLogin" onClick={onLogin} style={{ ...btn('ghost'), width: '100%' }}>Log in / Register</button>
          )}
        </div>
      </div>
      <div className="home-places">
        {places.map(place => (
          <button key={place.key} data-focus-key={place.key} onClick={place.onClick}>
            {place.icon}
            <span className="home-label"><strong>{place.name}</strong><span>{place.about}</span></span>
            <ChevronRight />
          </button>
        ))}
      </div>
      <div className="home-tools">
        <button data-focus-key="onDev" onClick={onDev}><FlaskConical /> Dev mode — solo test</button>
        <button data-focus-key="onAdmin" onClick={onAdmin}><Settings /> Admin</button>
      </div>
    </div>
  )
}
