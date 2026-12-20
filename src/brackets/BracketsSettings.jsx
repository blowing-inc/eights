import { useEffect, useState } from 'react'
import { FIELD_SIZES } from './bracketLayout.js'
import './Brackets.css'

export const defaultBracketSettings = {
  fieldSize: 16, arenaCount: 8, arenaSource: 'players', playerArenaCount: 4, playlistId: null, playlistName: null,
  arenaDeal: 'stage', revealField: 'announce', hideArenaPool: false,
  isPublic: false, spectatorsAllowed: true, anonymousCombatants: false, blindVoting: false, biosRequired: false,
  allowEvolutions: true, arenaEvolutionEnabled: false, allowMerges: true,
}

const SOURCES = [
  ['players', 'Player-created', 'Players fill every arena slot. Old favorites are welcome.'],
  ['playlist', 'Playlist', 'Every arena comes from an Arena Playlist. Players draft combatants only.'],
  ['mixed', 'Mixed', 'Players fill some slots and a Playlist supplies the rest.'],
]
const DEALS = [
  ['stage', 'Shuffle each stage', 'Every stage deals from a fresh shuffle of the full pool.'],
  ['exhaust', 'Exhaust the deck', 'Keep dealing until every arena has been used, then shuffle again.'],
  ['random', 'Pure random', 'Any arena can come up in any round.'],
]
const REVEALS = [
  ['announce', 'Announce the field', 'Meet every combatant and see the pairings before the first round.'],
  ['meet', 'Reveal opponents as they meet', 'Keep each matchup a surprise until it starts.'],
]
const SWITCHES = [
  ['isPublic', 'Open lobby', 'Anyone can browse and join without an invite code'],
  ['spectatorsAllowed', 'Allow spectators', 'Let others watch and react without voting'],
  ['anonymousCombatants', 'Anonymous combatants', 'Hide who made a combatant until it is eliminated'],
  ['blindVoting', 'Blind voting', 'Hide votes until everyone has picked'],
  ['biosRequired', 'Bios required', 'Every submitted combatant needs a bio'],
  ['allowEvolutions', 'Combatant evolution', 'Winners can become a new form'],
  ['arenaEvolutionEnabled', 'Arena evolution', 'The host can change an arena once while it is being fought in'],
  ['allowMerges', 'Merges', 'A draw can become one merged combatant'],
]

export function Choices({ label, name, options, value, onChange, disabled }) {
  return <fieldset className="bk-choices" disabled={disabled}>
    <legend>{label}</legend>
    {options.map(([option, title, description]) => <label key={option} data-picked={value === option}>
      <input type="radio" name={name} value={option} checked={value === option} onChange={() => onChange(option)} />
      <span><strong>{title}</strong>{description && <small>{description}</small>}</span>
    </label>)}
  </fieldset>
}

export function Stepper({ label, hint, value, min, max, onChange, disabled }) {
  return <div className="bk-setting" role="group" aria-label={label}>
    <div><span>{label}</span>{hint && <small>{hint}</small>}</div>
    <div className="bk-stepper">
      <button type="button" aria-label={'Fewer: ' + label} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}>−</button>
      <output aria-live="polite">{value}</output>
      <button type="button" aria-label={'More: ' + label} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  </div>
}

// A change that keeps the rest of the settings consistent. The default pool is half
// the field, so it follows the field until the host picks another number.
export function withFieldSize(settings, fieldSize) {
  const followed = settings.arenaCount === settings.fieldSize / 2
  const arenaCount = followed ? fieldSize / 2 : settings.arenaCount
  return { ...settings, fieldSize, arenaCount, playerArenaCount: mixedCount(settings.playerArenaCount, arenaCount) }
}
// A mixed pool needs at least one arena from each source.
const mixedCount = (count, arenaCount) => Math.max(1, Math.min(count, arenaCount - 1))

// What has to change before this room can start, or null.
export function playlistProblem(settings, size) {
  if (settings.arenaSource === 'players') return null
  if (!settings.playlistId) return { kind: 'missing' }
  const need = settings.arenaSource === 'mixed' ? settings.arenaCount - settings.playerArenaCount : settings.arenaCount
  return size !== undefined && size < need ? { kind: 'small', have: size, need } : null
}

function PlaylistPicker({ settings, api, onChange }) {
  const [playlists, setPlaylists] = useState(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    api.playlists().then(found => { if (active) { setPlaylists(found); setFailed(false) } }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [api, attempt])
  const selected = playlists?.find(p => p.id === settings.playlistId)
  const problem = playlistProblem(settings, selected?.arenaCount)

  return <div className="bk-panel">
    <label className="bk-field">Arena Playlist
      <select value={settings.playlistId || ''} onChange={event => {
        const playlist = playlists.find(p => p.id === event.target.value)
        onChange({ ...settings, playlistId: playlist?.id || null, playlistName: playlist?.name || null })
      }} disabled={!playlists}>
        <option value="">{playlists ? 'Choose a Playlist' : 'Loading…'}</option>
        {settings.playlistId && !selected && <option value={settings.playlistId}>{settings.playlistName || 'Selected Playlist'}</option>}
        {playlists?.map(p => <option key={p.id} value={p.id}>{p.name} ({p.arenaCount})</option>)}
      </select>
    </label>
    {failed && <p role="alert">Could not load your Playlists. <button type="button" className="round-button" onClick={() => setAttempt(attempt + 1)}>Try again</button></p>}
    {playlists?.length === 0 && <p className="round-hint">No Playlists yet. Create one in The Workshop, or let players bring the arenas.</p>}
    {problem?.kind === 'small' && <div className="round-notice" data-tone="warning" role="status">
      <p><strong>{selected.name}</strong> has {problem.have} {problem.have === 1 ? 'arena' : 'arenas'} and this pool needs {problem.need}.</p>
      <div className="bk-row">
        {problem.have > 0 && settings.arenaSource === 'playlist' && <>
          <button type="button" className="round-button" onClick={() => onChange({ ...settings, arenaCount: problem.have })}>Use {problem.have === 1 ? 'that arena' : 'all ' + problem.have}</button>
          <button type="button" className="round-button" onClick={() => onChange({ ...settings, arenaSource: 'mixed', playerArenaCount: settings.arenaCount - problem.have })}>Players add {problem.need - problem.have}</button>
        </>}
        {problem.have > 0 && settings.arenaSource === 'mixed' && <button type="button" className="round-button"
          onClick={() => onChange({ ...settings, playerArenaCount: settings.arenaCount - problem.have })}>Players add {settings.arenaCount - problem.have}</button>}
        <button type="button" className="round-button" onClick={() => onChange({ ...settings, arenaSource: 'players' })}>Players bring them all</button>
      </div>
    </div>}
  </div>
}

// Settings for a bracket, before the draft starts. Saves nothing itself.
//   api   { playlists() } resolving to [{ id, name, arenaCount }]
export default function BracketsSettings({ value: settings, onChange, api, disabled }) {
  const set = change => onChange({ ...settings, ...change })
  const maxArenas = 64
  return <div className="bk-settings">
    <fieldset className="bk-sizes" disabled={disabled}>
      <legend>Field</legend>
      {FIELD_SIZES.map(size => <label key={size} data-picked={settings.fieldSize === size}>
        <input type="radio" name="field-size" value={size} checked={settings.fieldSize === size} onChange={() => onChange(withFieldSize(settings, size))} />
        <strong>{size}</strong><small>{size - 1} rounds</small>
      </label>)}
    </fieldset>

    <Choices label="Reveals" name="reveal-field" options={REVEALS} value={settings.revealField} disabled={disabled} onChange={revealField => set({ revealField })} />

    <Choices label="Arenas" name="arena-source" options={SOURCES} value={settings.arenaSource} disabled={disabled}
      onChange={arenaSource => set({ arenaSource, ...(arenaSource === 'mixed' && { arenaCount: Math.max(2, settings.arenaCount), playerArenaCount: mixedCount(settings.playerArenaCount, Math.max(2, settings.arenaCount)) }) })} />
    {settings.arenaSource !== 'players' && <PlaylistPicker settings={settings} api={api} onChange={onChange} />}
    <div>
      <Stepper label="Arenas in the pool" hint={settings.arenaCount === 1 ? 'One arena for the whole bracket' : 'The default is half the field'} value={settings.arenaCount}
        min={settings.arenaSource === 'mixed' ? 2 : 1} max={maxArenas} disabled={disabled}
        onChange={arenaCount => set({ arenaCount, playerArenaCount: mixedCount(settings.playerArenaCount, arenaCount) })} />
      {settings.arenaSource === 'mixed' && <Stepper label="Filled by players" hint={settings.arenaCount - settings.playerArenaCount + ' from the Playlist'} value={settings.playerArenaCount}
        min={1} max={settings.arenaCount - 1} disabled={disabled} onChange={playerArenaCount => set({ playerArenaCount })} />}
      <Toggle label="Hide the arena pool" hint="Keep every arena secret until a matchup starts in it" value={settings.hideArenaPool} disabled={disabled} onChange={hideArenaPool => set({ hideArenaPool })} />
    </div>
    {settings.arenaCount > 1 && <Choices label="Dealing arenas" name="arena-deal" options={DEALS} value={settings.arenaDeal} disabled={disabled} onChange={arenaDeal => set({ arenaDeal })} />}

    <fieldset className="bk-switches"><legend>Table rules</legend>
      {SWITCHES.map(([key, label, hint]) => <Toggle key={key} label={label} hint={hint} value={settings[key]} disabled={disabled} onChange={on => set({ [key]: on })} />)}
    </fieldset>
  </div>
}

function Toggle({ label, hint, value, onChange, disabled }) {
  return <div className="bk-setting">
    <div><span>{label}</span><small>{hint}</small></div>
    <button type="button" className="setting-switch" role="switch" aria-label={label} aria-checked={Boolean(value)} disabled={disabled} onClick={() => onChange(!value)} />
  </div>
}

const titleOf = (options, value) => options.find(([key]) => key === value)?.[1]

// The same settings as the table agreed to them, for anyone who cannot change them.
export function SettingsSummary({ settings }) {
  const on = SWITCHES.filter(([key]) => settings[key] && key !== 'isPublic').map(([, label]) => label)
  return <dl className="bk-summary">
    <div><dt>Field</dt><dd>{settings.fieldSize} combatants, {settings.fieldSize - 1} rounds</dd></div>
    <div><dt>Reveals</dt><dd>{titleOf(REVEALS, settings.revealField)}{settings.hideArenaPool && ', arenas hidden'}</dd></div>
    <div><dt>Arenas</dt><dd>{settings.arenaCount} · {titleOf(SOURCES, settings.arenaSource)}{settings.playlistName && settings.arenaSource !== 'players' && ' · ' + settings.playlistName}
      {settings.arenaCount > 1 && ' · ' + titleOf(DEALS, settings.arenaDeal)}</dd></div>
    {on.length > 0 && <div><dt>Table rules</dt><dd>{on.join(', ')}</dd></div>}
  </dl>
}
