import { useUnsavedWork } from '../navigation.js'
import { useMemo, useState } from 'react'
import Screen from '../components/Screen.jsx'
import { btn, inp, lbl, tab } from '../styles.js'
import { sset, getArenaPickerOptions, getPlaylistPickerOptions } from '../supabase.js'
import { playerColor, buildArenaSnapshot } from '../gameLogic.js'
import BracketsSettings, { Choices, Stepper, Toggle } from '../brackets/BracketsSettings.jsx'
import { bracketLibrary } from '../bracketsApi.js'
import { defaultBracketSettings, normalizeBracketSettings } from '../bracketRules.js'

// Classic settings in the order a host meets them: who gets in, the draft, then the rounds.
const SETTING_GROUPS = [
  ['Who can come', [
    ['isPublic',            'Open lobby',           'Anyone can browse and join without an invite code'],
    ['spectatorsAllowed',   'Allow spectators',     'Let others watch without playing'],
  ]],
  ['The draft', [
    ['biosRequired',        'Bios required',        'Players must write a bio for each combatant'],
  ]],
  ['The rounds', [
    ['anonymousCombatants', 'Anonymous combatants', 'Hide owner names during voting'],
    ['blindVoting',         'Blind voting',         'Hide votes until everyone has picked'],
    ['allowEvolutions',     'Allow evolutions',     'Winners can be evolved into a new form after a round.', 'Winners carry forward unchanged in a series.'],
    ['allowDraws',          'Allow draws',          'Host can declare a round a draw instead of picking a winner.'],
  ]],
]

const MODES = [
  ['classic', 'Classic', 'Everyone drafts a roster, then one combatant each meets every round.'],
  ['brackets', 'Brackets', 'The table creates one field together. The combatants fight for the championship.'],
]

const ARENA_MODES = [
  { value: 'none',        label: 'None' },
  { value: 'single',      label: 'Single' },
  { value: 'random-pool', label: 'Random pool' },
  { value: 'playlist',    label: 'Playlist' },
]

const POOL_OPTIONS = [
  { value: 'standard',       label: 'Standard' },
  { value: 'wacky',          label: 'Wacky' },
  { value: 'league',         label: 'League' },
  { value: 'weighted-liked', label: 'Fan favourites' },
]

const defaults = { rosterSize: 8, isPublic: false, spectatorsAllowed: true, anonymousCombatants: false, blindVoting: false, biosRequired: false, allowEvolutions: true, allowDraws: true, allowMerges: true, arenaMode: 'none', arenaConfig: null, arenaEvolutionEnabled: false }

export default function CreateRoom({ playerId, playerName, setPlayerName, lockedName, isGuest, onLogin, onCreated, onBack, seasonId, bracketSettings }) {
  const [name, setName] = useState(playerName)
  const [loading, setLoading] = useState(false)
  const [settings, setSettings] = useState(defaults)
  // Next Game arrives with the last bracket's settings and nothing else.
  const [mode, setMode] = useState(bracketSettings ? 'brackets' : 'classic')
  const [firstBracket] = useState(() => normalizeBracketSettings(bracketSettings || defaultBracketSettings))
  const [bracket, setBracket] = useState(firstBracket)
  const library = useMemo(() => bracketLibrary(playerId), [playerId])
  useUnsavedWork(name !== playerName || JSON.stringify(settings) !== JSON.stringify(defaults) || JSON.stringify(bracket) !== JSON.stringify(firstBracket))

  // Arena picker state for single mode
  const [arenas,       setArenas]       = useState([])
  const [arenaSearch,  setArenaSearch]  = useState('')
  const [arenasLoaded, setArenasLoaded] = useState(false)

  // Playlist picker state
  const [playlists,       setPlaylists]       = useState([])
  const [playlistSearch,  setPlaylistSearch]  = useState('')
  const [playlistsLoaded, setPlaylistsLoaded] = useState(false)

  function toggle(key) { setSettings(s => ({ ...s, [key]: !s[key] })) }

  function selectArenaMode(mode) {
    setSettings(s => ({ ...s, arenaMode: mode, arenaConfig: null }))
    setArenaSearch('')
    setPlaylistSearch('')
    if (mode === 'single' && !arenasLoaded) {
      getArenaPickerOptions(playerId).then(data => { setArenas(data); setArenasLoaded(true) })
    }
    if (mode === 'random-pool') {
      setSettings(s => ({ ...s, arenaMode: mode, arenaConfig: { pool: 'standard', excludeSeries: false } }))
    }
    if (mode === 'playlist' && !playlistsLoaded) {
      getPlaylistPickerOptions(playerId).then(data => { setPlaylists(data); setPlaylistsLoaded(true) })
    }
  }

  function pickPlaylist(playlist) {
    setSettings(s => ({ ...s, arenaConfig: { playlistId: playlist.id, playlistName: playlist.name } }))
  }

  function clearPlaylistSelection() {
    setSettings(s => ({ ...s, arenaConfig: null }))
  }

  function pickArena(arena) {
    setSettings(s => ({ ...s, arenaConfig: { arenaId: arena.id, arenaSnapshot: buildArenaSnapshot(arena) } }))
  }

  function clearArenaSelection() {
    setSettings(s => ({ ...s, arenaConfig: null }))
  }

  function setPool(pool) {
    setSettings(s => ({ ...s, arenaConfig: { ...(s.arenaConfig || {}), pool } }))
  }

  function toggleExcludeSeries() {
    setSettings(s => ({ ...s, arenaConfig: { ...(s.arenaConfig || {}), excludeSeries: !(s.arenaConfig?.excludeSeries) } }))
  }

  async function create() {
    if (loading || !name.trim()) return
    setLoading(true)
    const roomCode = Math.random().toString(36).slice(2, 6).toUpperCase()
    const brackets = mode === 'brackets'
    const room = {
      id: roomCode, code: roomCode, host: playerId, phase: 'lobby',
      ...(brackets ? { mode } : { seriesOwnerId: playerId }),
      players: [{ id: playerId, name: name.trim(), color: playerColor(0), ready: false, isGuest }],
      combatants: {}, rounds: [], currentRound: 0, createdAt: Date.now(),
      settings: brackets ? normalizeBracketSettings(bracket) : settings,
      ...(seasonId ? { seasonId } : {}),
    }
    try {
      await sset('room:' + roomCode, room)
    } catch {
      // sset already raised the save alert. Keep the form available for retry.
      setLoading(false)
      return
    }
    sessionStorage.setItem('eights_pname', name.trim())
    setPlayerName(name.trim())
    setLoading(false)
    onCreated(room)
  }

  const filteredArenas = arenaSearch.trim()
    ? arenas.filter(a => a.name.toLowerCase().includes(arenaSearch.trim().toLowerCase()) || (a.bio || '').toLowerCase().includes(arenaSearch.trim().toLowerCase()))
    : arenas

  const filteredPlaylists = playlistSearch.trim()
    ? playlists.filter(p => p.name.toLowerCase().includes(playlistSearch.trim().toLowerCase()))
    : playlists

  const selectedArenaSnapshot = settings.arenaConfig?.arenaSnapshot || null
  const selectedPlaylist = settings.arenaConfig?.playlistId ? { id: settings.arenaConfig.playlistId, name: settings.arenaConfig.playlistName } : null

  return (
    <Screen wide="form" title="New room" onBack={onBack}>
      {lockedName ? <p className="screen-intro">Hosting as <strong>{name}</strong>.</p> : <div style={{ maxWidth: 500 }}>
        <label htmlFor="host-name" style={lbl}>Your name</label>
        <input id="host-name" style={inp()} value={name} onChange={e => setName(e.target.value)} placeholder="Enter your name" onKeyDown={e => e.key === 'Enter' && create()} autoFocus />
      </div>}

      {isGuest && (
        <p style={{ fontSize: 12, color: 'var(--color-text-warning)', margin: '-4px 0 var(--space-4)' }}>
          Hosting as a guest? Return in this browser to keep your seat. A participating Super Host can step in after 60 seconds away.{' '}
          <button onClick={onLogin} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-warning)', fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}>Log in first →</button>
        </p>
      )}

      {!seasonId && <div className="room-mode">
        <Choices label="Game" name="game-mode" options={MODES} value={mode} onChange={setMode} />
      </div>}

      {mode === 'brackets' ? <div className="room-mode" style={{ margin: '1.25rem 0' }}>
        <BracketsSettings value={bracket} onChange={setBracket} api={library} />
      </div> : <>
      <div className="settings-groups">
      {SETTING_GROUPS.map(([title, rows]) => (
        <section key={title} className="settings-group">
          <h3>{title}</h3>
          {title === 'The draft' && <Stepper label="Roster size" hint="Combatants each player drafts" value={settings.rosterSize} min={3} max={12}
            onChange={rosterSize => setSettings(s => ({ ...s, rosterSize }))} />}
          {rows.map(([key, label, hint, hintWhenOff]) => (
            <Toggle key={key} label={label} hint={!settings[key] && hintWhenOff || hint} value={settings[key]} onChange={() => toggle(key)} />
          ))}
          {title === 'The rounds' && settings.allowDraws && (
            <Toggle label="Allow merges" hint="Combatants that draw can merge into a new combined form." value={settings.allowMerges} onChange={() => toggle('allowMerges')} />
          )}
        </section>
      ))}

      {/* ── Arena ───────────────────────────────────────────────────────── */}
      <section className="settings-group">
        <h3>Arena</h3>
        {/* Mode selector */}
        <div style={{ display: 'flex', gap: 4, margin: 'var(--space-2) 0 var(--space-3)' }}>
          {ARENA_MODES.map(({ value, label, disabled }) => (
            <button
              key={value}
              onClick={() => !disabled && selectArenaMode(value)}
              disabled={disabled}
              aria-pressed={settings.arenaMode === value}
              style={{
                ...tab(settings.arenaMode === value),
                flex: '1 1 auto',
                whiteSpace: 'nowrap',
                opacity: disabled ? 0.4 : 1,
                cursor: disabled ? 'default' : 'pointer',
                padding: '6px 4px',
              }}
              title={disabled ? 'Coming soon' : undefined}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Arena evolution — available for any non-none mode */}
        {settings.arenaMode !== 'none' && (
          <Toggle
            label="Arena evolution"
            hint="Host can evolve the arena after any round"
            value={settings.arenaEvolutionEnabled}
            onChange={() => toggle('arenaEvolutionEnabled')}
          />
        )}

        {/* Single mode: arena search + select */}
        {settings.arenaMode === 'single' && (
          <div>
            {selectedArenaSnapshot ? (
              <div style={{ background: 'var(--surface-card)', border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--border-radius-md)', padding: '10px 14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)' }}>{selectedArenaSnapshot.name}</div>
                    {selectedArenaSnapshot.description && (
                      <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '3px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                        {selectedArenaSnapshot.description}
                      </p>
                    )}
                    {selectedArenaSnapshot.houseRules && (
                      <p style={{ fontSize: 11, color: 'var(--color-text-tertiary)', margin: '3px 0 0', fontStyle: 'italic' }}>
                        Rules: {selectedArenaSnapshot.houseRules.length > 60 ? selectedArenaSnapshot.houseRules.slice(0, 60) + '…' : selectedArenaSnapshot.houseRules}
                      </p>
                    )}
                  </div>
                  <button onClick={clearArenaSelection} style={{ ...btn('ghost'), padding: '3px 10px', fontSize: 12, flexShrink: 0 }}>Change</button>
                </div>
              </div>
            ) : (
              <>
                <input
                  style={{ ...inp(), margin: '12px 0 6px' }}
                  value={arenaSearch}
                  onChange={e => setArenaSearch(e.target.value)}
                  placeholder="Search arenas…"
                  autoFocus
                />
                {!arenasLoaded ? (
                  <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>Loading…</p>
                ) : filteredArenas.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>
                    {arenas.length === 0 ? 'No arenas yet — create one in The Workshop first.' : 'No arenas match your search.'}
                  </p>
                ) : (
                  <div style={{ border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden', maxHeight: 240, overflowY: 'auto' }}>
                    {filteredArenas.map((arena, i) => (
                      <button
                        key={arena.id}
                        onClick={() => pickArena(arena)}
                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: i % 2 === 0 ? 'var(--color-background-secondary)' : 'var(--color-background-primary)', border: 'none', borderTop: i === 0 ? 'none' : '1px solid var(--color-border-tertiary)', cursor: 'pointer' }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)' }}>{arena.name}</span>
                          {arena.status === 'stashed' && (
                            <span style={{ fontSize: 10, padding: '1px 7px', borderRadius: 99, background: 'var(--color-background-tertiary)', border: '1px solid var(--color-border-secondary)', color: 'var(--color-text-tertiary)' }}>stashed</span>
                          )}
                        </div>
                        {arena.bio && (
                          <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical' }}>
                            {arena.bio}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Random pool mode: pool selector + series exclusion */}
        {settings.arenaMode === 'random-pool' && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '12px 0 6px' }}>Pool</div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 12 }}>
              {POOL_OPTIONS.map(({ value, label }) => (
                <button
                  key={value}
                  onClick={() => setPool(value)}
                  aria-pressed={settings.arenaConfig?.pool === value}
                  style={tab(settings.arenaConfig?.pool === value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <Toggle
              label="Exclude series arenas"
              hint="Skip arenas already played in the current series"
              value={settings.arenaConfig?.excludeSeries || false}
              onChange={toggleExcludeSeries}
            />
          </div>
        )}

        {/* Playlist mode: playlist search + select */}
        {settings.arenaMode === 'playlist' && (
          <div>
            {selectedPlaylist ? (
              <div style={{ background: 'var(--surface-card)', border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--border-radius-md)', padding: '10px 14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)' }}>{selectedPlaylist.name}</div>
                  </div>
                  <button onClick={clearPlaylistSelection} style={{ ...btn('ghost'), padding: '3px 10px', fontSize: 12, flexShrink: 0 }}>Change</button>
                </div>
              </div>
            ) : (
              <>
                <input
                  style={{ ...inp(), margin: '12px 0 6px' }}
                  value={playlistSearch}
                  onChange={e => setPlaylistSearch(e.target.value)}
                  placeholder="Search playlists…"
                  autoFocus
                />
                {!playlistsLoaded ? (
                  <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>Loading…</p>
                ) : filteredPlaylists.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>
                    {playlists.length === 0 ? 'No playlists yet — create one in The Workshop first.' : 'No playlists match your search.'}
                  </p>
                ) : (
                  <div style={{ border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden', maxHeight: 240, overflowY: 'auto' }}>
                    {filteredPlaylists.map((playlist, i) => (
                      <button
                        key={playlist.id}
                        onClick={() => pickPlaylist(playlist)}
                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: i % 2 === 0 ? 'var(--color-background-secondary)' : 'var(--color-background-primary)', border: 'none', borderTop: i === 0 ? 'none' : '1px solid var(--color-border-tertiary)', cursor: 'pointer' }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)' }}>{playlist.name}</span>
                          {playlist.status === 'stashed' && (
                            <span style={{ fontSize: 10, padding: '1px 7px', borderRadius: 99, background: 'var(--color-background-tertiary)', border: '1px solid var(--color-border-secondary)', color: 'var(--color-text-tertiary)' }}>stashed</span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>
      </div>
      </>}

      <button style={{ ...btn('primary'), maxWidth: 500, margin: '0 auto' }} onClick={create} disabled={!name.trim() || loading}>{loading ? 'Creating…' : 'Create room'}</button>
    </Screen>
  )
}
