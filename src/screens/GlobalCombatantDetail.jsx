import { Download, Pencil } from 'lucide-react'
import { confirmLeave, useUnsavedWork } from '../navigation.js'
import { useState, useEffect, useRef } from 'react'
import Screen from '../components/Screen.jsx'
import TagChips from '../components/TagChips.jsx'
import TagInput from '../components/TagInput.jsx'
import { CombatantCareer } from '../components/Career.jsx'
import CombatantStory from '../components/CombatantStory.jsx'
import { BioHistory, Disclosure, EditButton, HeadToHead, RecordStats } from '../components/Detail.jsx'
import { btn, inp, lbl, sectionTitle } from '../styles.js'
import LivePortrait from '../components/LivePortrait.jsx'
import { getCombatant, updateGlobalCombatant, getLineageTree, getCombatantRecord, sget, superHostSetEntityTags, superHostInductHoF, superHostRemoveHoF, superHostEditHofNote, setCombatantGroups, getCombatantGroupIds, listPublishedGroups, getAwardsForCombatant } from '../supabase.js'
import { joinNames } from '../gameLogic.js'
import { computeSuperlatives, AWARD_TYPE_LABELS } from '../awards.js'
import { buildStoryFromLineageTree } from '../lineage.js'
import { downloadFile, formatCombatantHistory } from '../export.js'
import GameSummaryScreen from './GameSummaryScreen.jsx'

// What made this form: who it beat, or who merged into it. rooms is null while games load.
function BornFrom({ bornFrom, rooms, onViewRoom }) {
  const { type, gameCode, roundNumber, parentNames, opponentName } = bornFrom
  const room = rooms?.[gameCode]
  const merge = type === 'merge' ? room?.rounds?.find(r => r.number === roundNumber)?.merge : null
  const owners = [...new Set([merge?.primaryOwnerName, ...(merge?.coOwnerNames || [])].filter(Boolean))]
  return (
    <div className="born-from">
      <p>
        ⚡ {type === 'merge'
          ? <><strong>{joinNames(parentNames)}</strong> merged</>
          : <>Beat <strong>{opponentName || 'an opponent'}</strong></>}
        {gameCode && <> in <span title={rooms && !room ? 'Game no longer in database' : undefined}>{gameCode} R{roundNumber}</span></>}
        {owners.length > 0 && <>, by {owners.join(', ')}</>}
      </p>
      {merge?.mergeNote && <p><em>"{merge.mergeNote}"</em></p>}
      {/* Holds its place while the games load, so coming back lands on the same spot. */}
      {gameCode && (room || !rooms) && <button type="button" disabled={!room} title="View game summary" onClick={() => onViewRoom(room, roundNumber)}>See the round<span className="sr-only">, {gameCode} round {roundNumber}</span></button>}
    </div>
  )
}

// Renders a lineage tree (handles both linear chains and branching).
// rawTree: raw combatant rows from getLineageTree — used for the parent→children map
//          (branching support) and for navigation data when a node is tapped.
// onViewCombatant: optional — if provided, non-current nodes become tappable links.
function LineageSection({ title, story, rawTree, currentId, onViewCombatant, onViewRoom }) {
  // selectedId drives the ancestry highlight — defaults to the current combatant.
  const [selectedId, setSelectedId] = useState(currentId)

  // validRooms: null = still loading, otherwise { [gameCode]: roomData | null }
  // null value means the room was not found in the DB (old/deleted game).
  const [validRooms, setValidRooms] = useState(null)

  useEffect(() => {
    const codes = [...new Set(story.flatMap(n => n.bornFrom?.gameCode ? [n.bornFrom.gameCode] : []))]
    if (codes.length === 0) { setValidRooms({}); return }
    Promise.all(codes.map(code => sget(code).then(data => [code, data])))
      .then(pairs => setValidRooms(Object.fromEntries(pairs)))
  }, [story])

  // Build parent→children map and child→parent map from raw tree data.
  const childMap  = {}
  const parentMap = {}  // combatantId → parentCombatantId
  ;(rawTree || []).forEach(raw => {
    const pid = raw.lineage?.parentId
    if (!pid) return
    const node = story.find(n => n.combatantId === raw.id)
    if (node) {
      if (!childMap[pid]) childMap[pid] = []
      childMap[pid].push(node)
      parentMap[raw.id] = pid
    }
  })
  // Fallback for trees without rawTree (shouldn't happen, but keeps rendering safe)
  if (!rawTree || rawTree.length === 0) {
    story.forEach((node, i) => {
      if (i === 0) return
      const parent = story[i - 1]
      if (!childMap[parent.combatantId]) childMap[parent.combatantId] = []
      childMap[parent.combatantId].push(node)
      parentMap[node.combatantId] = parent.combatantId
    })
  }

  // Collect all ancestors of selectedId so they can be muted-highlighted.
  const ancestorIds = new Set()
  let walk = parentMap[selectedId]
  while (walk) { ancestorIds.add(walk); walk = parentMap[walk] }

  function renderNode(node) {
    const isCurrent   = node.combatantId === currentId
    const isSelected  = node.combatantId === selectedId
    const isAncestor  = ancestorIds.has(node.combatantId)
    const children    = childMap[node.combatantId] || []
    const rawRecord   = (rawTree || []).find(r => r.id === node.combatantId)
    const canTap      = !isCurrent && onViewCombatant && rawRecord

    // Dot color: bright blue when selected, muted blue when ancestor, dim otherwise.
    // Using border-info (not text-info) for ancestors keeps them clearly below selected.
    const dotColor = isSelected
      ? 'var(--color-text-info)'
      : isAncestor
        ? 'var(--color-border-info)'
        : 'var(--color-border-secondary)'

    // Row background: info tint only for selected. Ancestors use text color instead
    // of background — background-tertiary is nearly invisible in dark mode.
    const rowBg = isSelected ? 'var(--color-background-info)' : 'transparent'

    // Text color: bold primary for selected, info-blue for ancestors (readable in
    // both modes and clearly "medium" between selected and unrelated nodes).
    const textColor = isSelected
      ? 'var(--color-text-primary)'
      : isAncestor
        ? 'var(--color-text-info)'
        : 'var(--color-text-secondary)'

    function handleClick() {
      setSelectedId(node.combatantId)
      if (canTap) onViewCombatant(rawRecord)
    }

    return (
      <div key={node.combatantId}>
        {/* Node row */}
        <div
          onClick={handleClick}
          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 6px', margin: '1px -6px', borderRadius: 6, background: rowBg, cursor: 'pointer', transition: 'background 0.15s' }}
        >
          <div style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: dotColor, transition: 'background 0.15s' }} />
          <span style={{ fontSize: 14, fontWeight: isSelected ? 500 : 400, color: textColor, textDecoration: canTap ? 'underline' : 'none', textDecorationColor: 'var(--color-border-tertiary)', transition: 'color 0.15s' }}>
            {node.name}
          </span>
          {isCurrent && (
            <span className="keep-whole" style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-info)', color: 'var(--color-text-info)', border: '1px solid var(--color-border-info)', borderRadius: 99 }}>
              this form
            </span>
          )}
          {!isCurrent && children.length === 0 && (
            <span className="keep-whole" style={{ fontSize: 11, padding: '2px 6px', background: 'var(--surface-card)', color: 'var(--color-text-tertiary)', border: '1px solid var(--color-border-tertiary)', borderRadius: 99 }}>
              latest
            </span>
          )}
        </div>

        {/* Children — tree line connects parent dot to all siblings */}
        {children.length > 0 && (
          <div style={{ marginLeft: 3, paddingLeft: 13, borderLeft: '1.5px solid var(--color-border-tertiary)' }}>
            {children.map((child, i) => (
              <div key={child.combatantId}>
                {/* Sibling separator — borderTop is cross-browser reliable; sub-pixel heights are not */}
                {i > 0 && (
                  <div style={{ borderTop: '1px solid var(--color-border-tertiary)', margin: '6px 0' }} />
                )}
                {/* Evolution / merge event */}
                {child.bornFrom && (
                  <BornFrom bornFrom={child.bornFrom} rooms={validRooms} onViewRoom={onViewRoom} />
                )}
                {renderNode(child)}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  const root = story.find(n => n.generation === 0)
  if (!root) return null

  return (
    <div style={{ marginBottom: '1.5rem', padding: '14px 16px', background: 'var(--surface-card)', borderRadius: 'var(--border-radius-lg)', border: '1px solid var(--color-border-tertiary)' }}>
      <h3 style={{ ...sectionTitle, margin: '0 0 12px' }}>
        {title}
      </h3>
      {renderNode(root)}
    </div>
  )
}

export default function GlobalCombatantDetail({ combatant: init, playerId, playerName, isSuperHost, onBack, onDraw, onViewCombatant }) {
  const [c, setC] = useState(init)
  const [editMode, setEditMode] = useState(false)
  const [editName, setEditName] = useState(init.name)
  const [editBio,  setEditBio]  = useState(init.bio || '')
  const [editTags, setEditTags] = useState(init.tags || [])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [confirmPending, setConfirmPending] = useState(false)
  useUnsavedWork(editMode && (editName !== c.name || editBio !== (c.bio || '') ||
    JSON.stringify(editTags) !== JSON.stringify(c.tags || [])))
  const [historyOpen,   setHistoryOpen]   = useState(false)
  const [lineageStory,  setLineageStory]  = useState([])  // heritage chain (where this combatant sits)
  const [lineageTree,   setLineageTree]   = useState([])  // raw tree data for heritage — needed for branching child map + navigation
  const [ownChainStory, setOwnChainStory] = useState([])  // standalone tree (variants produced from this combatant as root)
  const [ownChainTree,  setOwnChainTree]  = useState([])  // raw tree data for own chain — needed for navigation
  const [h2hOpen,  setH2hOpen]  = useState(false)
  const [h2hRows,  setH2hRows]  = useState(null)   // null = not yet loaded
  const [story,    setStory]    = useState(null)   // debut and runs. null while loading, after a failed read, or with no rounds
  const [roomOverlay, setRoomOverlay] = useState(null) // { room, initialRound, returnTo }

  // Super Host state
  const [shTagEdit,     setShTagEdit]     = useState(false)
  const [shEditTags,    setShEditTags]    = useState(init.tags || [])
  const [shTagSaving,   setShTagSaving]   = useState(false)
  const [shHofOpen,     setShHofOpen]     = useState(false)
  const [shHofNote,     setShHofNote]     = useState('')
  const [shHofSaving,   setShHofSaving]   = useState(false)
  const [shHofError,    setShHofError]    = useState('')
  const [shNoteEdit,    setShNoteEdit]    = useState(false)
  const [shNoteVal,     setShNoteVal]     = useState('')
  const [shGroupOpen,   setShGroupOpen]   = useState(false)
  const [shGroupIds,    setShGroupIds]    = useState(null)
  const [shSavedGroupIds, setShSavedGroupIds] = useState(null)  // null = not loaded
  const [shGroupLoadFailed, setShGroupLoadFailed] = useState(false)
  const shGroupLoad = useRef(null)  // the read still wanted. Cancel or a newer read replaces it
  const [shAllGroups,   setShAllGroups]   = useState(null)
  const [shGroupSaving, setShGroupSaving] = useState(false)
  const [shGroupError,  setShGroupError]  = useState('')

  const [combatantAwards, setCombatantAwards] = useState([])

  const canEdit = c.owner_id === playerId
  const totalRounds = (c.wins || 0) + (c.losses || 0) + (c.draws || 0)
  const history    = c.bio_history || []
  const isVariant  = !!c.lineage
  const rootId     = c.lineage?.rootId || c.id

  useEffect(() => {
    // Heritage chain — where this combatant sits within its ancestral tree
    getLineageTree(rootId).then(tree => {
      setLineageTree(tree)
      const story = buildStoryFromLineageTree(tree)
      if (story.length > 1) setLineageStory(story)
    })
    // Own chain — did this combatant start a separate standalone tree?
    // Only possible if it's a variant (rootId ≠ c.id), otherwise the call above already covers it.
    if (c.lineage) {
      getLineageTree(c.id).then(tree => {
        setOwnChainTree(tree)
        const story = buildStoryFromLineageTree(tree)
        if (story.length > 1) setOwnChainStory(story)
      })
    }
    // Load h2h eagerly so superlatives can show on first render.
    getCombatantRecord(c.id).then(record => {
      setH2hRows(record?.rivalries ?? [])
      setStory(record?.story ?? null)
    })
    // Load awards from the awards table (excludes mvp_record which is shown separately)
    getAwardsForCombatant(c.id).then(awards => {
      setCombatantAwards(awards.filter(a => a.type !== 'mvp'))
    })
  }, [rootId, c.id]) // eslint-disable-line react-hooks/exhaustive-deps

  function nameSlug() {
    return c.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 30)
  }
  function exportText() {
    const heritage = lineageTree.length > 0 ? lineageTree : [c]
    const own      = ownChainTree.length > 1 ? ownChainTree : []
    downloadFile(`eights-combatant-${nameSlug()}.txt`, formatCombatantHistory(c, heritage, own))
  }
  function exportJson() {
    const heritage = lineageTree.length > 0 ? lineageTree : [c]
    const own      = ownChainTree.length > 1 ? ownChainTree : []
    const payload  = own.length
      ? { heritage, ownChain: own }
      : heritage
    downloadFile(`eights-combatant-${nameSlug()}.json`, JSON.stringify(payload, null, 2), 'application/json')
  }

  function toggleH2h() {
    setH2hOpen(o => !o)
  }

  // Start from the newest text. The record on screen may be an older copy.
  async function startEdit() {
    setSaveError('')
    const latest = await getCombatant(c.id)
    if (!latest) { setSaveError('Could not open this record. Try again.'); return }
    setC(latest); setEditName(latest.name); setEditBio(latest.bio || ''); setEditTags(latest.tags || [])
    setEditMode(true)
  }

  async function saveEdit() {
    if (!editName.trim()) return
    // Published combatants require a one-step confirm before writing.
    if (c.status === 'published' && !confirmPending) {
      setConfirmPending(true)
      return
    }
    setSaving(true)
    const newName = editName.trim()
    const newBio  = editBio.trim()
    const entry = { name: c.name, bio: c.bio || '', updatedAt: new Date().toISOString(), updatedBy: playerName || 'unknown' }
    const newHistory = [...history, entry].slice(-20)
    try {
      await updateGlobalCombatant(c.id, { name: newName, bio: newBio, bio_history: newHistory, tags: editTags }, c.text_version)
      setC({ ...c, name: newName, bio: newBio, bio_history: newHistory, tags: editTags })
      setConfirmPending(false); setEditMode(false)
    } catch (error) {
      // Any other failure shows the shared save notice from updateGlobalCombatant.
      if (error.code === 'stale') { setSaveError(error.message); setConfirmPending(false) }
    }
    finally { setSaving(false) }
  }

  function cancelEdit() {
    if (!confirmLeave()) return
    setEditName(c.name); setEditBio(c.bio || ''); setEditTags(c.tags || [])
    setSaveError(''); setConfirmPending(false); setEditMode(false)
  }

  async function shSaveTags() {
    setShTagSaving(true)
    try {
      await superHostSetEntityTags('combatants', c.id, shEditTags)
      setC(prev => ({ ...prev, tags: shEditTags }))
      setShTagEdit(false)
    } catch {
      // The shared save notice explains the failure. Keep the editor open to retry.
    } finally {
      setShTagSaving(false)
    }
  }

  function finishHofSave(ok) {
    setShHofSaving(false)
    setShHofError(ok ? '' : 'Could not save the Hall of Fame change. Check your connection and try again.')
  }

  async function shInduct() {
    setShHofSaving(true)
    const ok = await superHostInductHoF(c.id, playerName, shHofNote)
    if (ok) {
      setC(prev => ({ ...prev, hall_of_fame: true, inducted_at: new Date().toISOString(), inducted_by: playerName, induction_note: shHofNote }))
      setShHofOpen(false); setShHofNote('')
    }
    finishHofSave(ok)
  }

  async function shRemoveHof() {
    setShHofSaving(true)
    const ok = await superHostRemoveHoF(c.id, playerName)
    if (ok) setC(prev => ({ ...prev, hall_of_fame: false, removed_at: new Date().toISOString(), removed_by: playerName }))
    finishHofSave(ok)
  }

  async function shSaveNote() {
    setShHofSaving(true)
    const ok = await superHostEditHofNote(c.id, shNoteVal)
    if (ok) {
      setC(prev => ({ ...prev, induction_note: shNoteVal }))
      setShNoteEdit(false)
    }
    finishHofSave(ok)
  }

  async function shLoadGroups() {
    const request = Symbol()
    shGroupLoad.current = request
    setShGroupLoadFailed(false)
    const [ids, groups] = await Promise.all([
      getCombatantGroupIds(c.id),
      listPublishedGroups(),
    ])
    if (request !== shGroupLoad.current) return
    // Saving replaces the whole set, so never offer it for a list that did not load.
    if (!ids) { setShGroupLoadFailed(true); return }
    setShGroupIds(ids); setShSavedGroupIds(ids)
    setShAllGroups(groups)
  }

  function shOpenGroups() {
    setShGroupOpen(true)
    if (shSavedGroupIds === null) shLoadGroups()
  }

  async function shSaveGroups() {
    setShGroupSaving(true)
    const ok = await setCombatantGroups(c.id, shGroupIds)
    setShGroupSaving(false)
    setShGroupError(ok ? '' : 'Could not save the groups. Check your connection and try again.')
    if (ok) {
      // Cancel may have restored the older groups while this was saving.
      setShGroupIds(shGroupIds); setShSavedGroupIds(shGroupIds)
      setShGroupOpen(false)
    }
  }

  // Restore the saved groups without another read.
  function shCancelGroups() {
    shGroupLoad.current = null
    setShGroupOpen(false); setShGroupError('')
    setShGroupIds(shSavedGroupIds)
  }

  if (roomOverlay) return <GameSummaryScreen {...roomOverlay} onClose={() => setRoomOverlay(null)} />

  return (
    <Screen wide="form" title={c.name} onBack={onBack}>
      <div className="detail">
      <div>

      {/* ── Identity ─────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: '1rem', overflowWrap: 'anywhere' }}>
        <div data-carry><LivePortrait combatantId={c.id} name={c.name} alt={'Portrait of ' + c.name} size={128} /></div>
        <div style={{ flex: '1 1 170px', minWidth: 0 }}>
          {c.hall_of_fame && (
            <span className="badge" data-tone="warning" title={c.inducted_by ? `Inducted by ${c.inducted_by}` : undefined} style={{ marginBottom: 6 }}>Hall of Fame</span>
          )}
          <p style={{ fontSize: 'var(--text-md)', color: 'var(--color-text-secondary)', margin: 0 }}>
            Created by {c.owner_name || 'unknown'}
            {c.source === 'created' && <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 6 }}>· Made in The Workshop</span>}
            {isVariant && <span style={{ color: 'var(--color-text-info)', marginLeft: 6 }}>· gen {c.lineage.generation}</span>}
          </p>
          {canEdit && onDraw && <button type="button" onClick={() => onDraw(c)} style={{ ...btn('ghost'), marginTop: 8, padding: '8px 14px', fontSize: 13 }}><Pencil /> Draw portrait</button>}
        </div>
      </div>

      {/* ── Bio ──────────────────────────────────────────────────────────── */}
      <div style={{ marginBottom: '1.5rem' }}>
        <div className="section-head">
          <h3 style={{ ...sectionTitle, margin: 0 }}>Bio</h3>
          {canEdit && !editMode && <EditButton onClick={startEdit} />}
        </div>
        {saveError && <p role="alert">{saveError}</p>}
        {editMode ? (
          <>
            <label style={lbl}>Name</label>
            <input style={inp()} value={editName} onChange={e => setEditName(e.target.value)} placeholder="Name" />
            <label style={lbl}>Bio</label>
            <textarea style={{ ...inp(), width: '100%', resize: 'vertical', height: 80 }} value={editBio} onChange={e => setEditBio(e.target.value)} placeholder="Bio (optional)" />
            <label style={{ ...lbl, marginTop: 4 }}>Tags</label>
            <TagInput value={editTags} onChange={setEditTags} />
            {confirmPending && (
              <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '8px 0 0', padding: '8px 10px', background: 'var(--surface-card)', borderRadius: 'var(--border-radius-md)', border: '1px solid var(--color-border-secondary)' }}>
                This combatant is published — edits become part of the permanent record.
              </p>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button style={btn('primary')} onClick={saveEdit} disabled={saving || !editName.trim()}>
                {saving ? 'Saving…' : confirmPending ? 'Confirm save' : 'Save'}
              </button>
              <button style={btn()} onClick={confirmPending ? () => setConfirmPending(false) : cancelEdit}>
                {confirmPending ? 'Go back' : 'Cancel'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p style={{ color: c.bio ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', fontSize: 'var(--text-md)', lineHeight: 1.5, margin: 0 }}>{c.bio || 'No bio yet.'}</p>
            {(c.tags || []).length > 0 && (
              <div style={{ marginTop: 8 }}>
                <TagChips tags={c.tags} />
              </div>
            )}
          </>
        )}
      </div>

      {/* ── Lineage — story first ────────────────────────────────────────── */}
      {lineageStory.length > 1 && (
        <LineageSection
          title="Heritage"
          story={lineageStory}
          rawTree={lineageTree}
          currentId={c.id}
          onViewCombatant={onViewCombatant}
          onViewRoom={(room, initialRound) => setRoomOverlay({ room, initialRound, returnTo: window.scrollY })}
        />
      )}
      {ownChainStory.length > 1 && (
        <LineageSection
          title="Standalone evolution"
          story={ownChainStory}
          rawTree={ownChainTree}
          currentId={c.id}
          onViewCombatant={onViewCombatant}
          onViewRoom={(room, initialRound) => setRoomOverlay({ room, initialRound, returnTo: window.scrollY })}
        />
      )}

      <CombatantStory story={story} onViewRoom={(room, initialRound) => setRoomOverlay({ room, initialRound, returnTo: window.scrollY })} />

      <CombatantCareer combatant={c} onViewRoom={async id => {
        const room = await sget('room:' + id)
        if (room) setRoomOverlay({ room, returnTo: window.scrollY })
      }} />

      {/* ── MVP record ───────────────────────────────────────────────────── */}
      {(c.mvp_record || []).length > 0 && (
        <div style={{ marginBottom: '1.5rem', padding: '14px 16px', background: 'var(--surface-card)', borderRadius: 'var(--border-radius-lg)', border: '1px solid var(--color-border-tertiary)' }}>
          <h3 style={{ ...sectionTitle, margin: '0 0 10px' }}>
            MVP
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(c.mvp_record || []).map((entry, i) => (
              <div key={i} style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>
                MVP in <span style={{ fontWeight: 500 }}>{entry.gameCode}</span>
                <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 6 }}>— {entry.voteShare}% of the vote{entry.coMvp ? ' (co-MVP)' : ''}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Awards ───────────────────────────────────────────────────────── */}
      {combatantAwards.length > 0 && (() => {
        const LAYER_ORDER = ['game', 'series', 'season', 'league']
        const byLayer = {}
        for (const a of combatantAwards) {
          if (!byLayer[a.layer]) byLayer[a.layer] = []
          byLayer[a.layer].push(a)
        }
        return (
          <div style={{ marginBottom: '1.5rem', padding: '14px 16px', background: 'var(--surface-card)', borderRadius: 'var(--border-radius-lg)', border: '1px solid var(--color-border-tertiary)' }}>
            <h3 style={{ ...sectionTitle, margin: '0 0 10px' }}>
              Awards
            </h3>
            {LAYER_ORDER.filter(l => byLayer[l]).map(layer => (
              <div key={layer} style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-tertiary)', textTransform: 'capitalize', marginBottom: 5 }}>{layer}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {byLayer[layer].map(a => (
                    <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 13 }}>
                      <span style={{ color: 'var(--color-text-primary)', fontWeight: 500 }}>
                        {AWARD_TYPE_LABELS[a.type] || a.type}
                        {a.co_award && <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginLeft: 4 }}>(shared)</span>}
                      </span>
                      {a.value != null && (
                        <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginLeft: 8 }}>{a.value}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )
      })()}

      </div>
      <aside aria-label="Record">
      {/* ── Stats ────────────────────────────────────────────────────────── */}
      <RecordStats record={c} />

      {/* ── Superlatives ─────────────────────────────────────────────────── */}
      {(() => {
        const sup = computeSuperlatives(c, h2hRows)
        return sup.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: '1.5rem' }}>
            {sup.map(({ label, tooltip }) => (
              <span key={label} title={tooltip} style={{ fontSize: 12, padding: '3px 10px', background: 'var(--surface-card)', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border-secondary)', borderRadius: 99, cursor: 'help' }}>
                {label}
              </span>
            ))}
          </div>
        ) : null
      })()}

      {(c.reactions_heart > 0 || c.reactions_angry > 0 || c.reactions_cry > 0) && (
        <div style={{ display: 'flex', gap: 8, marginBottom: '1.5rem' }}>
          {[['❤️', c.reactions_heart], ['😡', c.reactions_angry], ['😂', c.reactions_cry]].filter(([, n]) => n > 0).map(([icon, count]) => (
            <div key={icon} style={{ padding: '5px 12px', background: 'var(--surface-card)', borderRadius: 99, border: '1px solid var(--color-border-tertiary)', fontSize: 13, color: 'var(--color-text-secondary)' }}>
              {icon} {count}
            </div>
          ))}
        </div>
      )}

      {/* ── Head-to-head ─────────────────────────────────────────────────── */}
      {totalRounds > 0 && (
        <Disclosure label="Head-to-head" open={h2hOpen} onToggle={toggleH2h}><HeadToHead rows={h2hRows} /></Disclosure>
      )}

      {/* ── Bio history ──────────────────────────────────────────────────── */}
      {history.length > 0 && (
        <Disclosure label={`Bio history (${history.length})`} open={historyOpen} onToggle={() => setHistoryOpen(o => !o)}><BioHistory history={history} /></Disclosure>
      )}

      {/* ── Super Host panel ─────────────────────────────────────────────── */}
      {isSuperHost && c.status === 'published' && (
        <div style={{ marginTop: '1.5rem', borderTop: '1px solid var(--color-border-tertiary)', paddingTop: '1.5rem' }}>
          <h3 style={{ ...sectionTitle, margin: '0 0 12px' }}>Super Host</h3>

          {/* Tags */}
          <div style={{ marginBottom: '1rem' }}>
            <div className="section-head">
              <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Tags</span>
              {!shTagEdit && <EditButton onClick={() => { setShTagEdit(true); setShEditTags(c.tags || []) }}>Edit</EditButton>}
            </div>
            {shTagEdit ? (
              <>
                <TagInput value={shEditTags} onChange={setShEditTags} />
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button onClick={shSaveTags} disabled={shTagSaving} style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '7px' }}>{shTagSaving ? 'Saving…' : 'Save'}</button>
                  <button onClick={() => setShTagEdit(false)} style={{ ...btn(), flex: 1, fontSize: 13, padding: '7px' }}>Cancel</button>
                </div>
              </>
            ) : (
              (c.tags || []).length === 0 && <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)', margin: 0 }}>No tags</p>
            )}
          </div>

          {/* Group membership */}
          <div style={{ marginBottom: '1rem' }}>
            <div className="section-head">
              <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Groups</span>
              {!shGroupOpen && <EditButton onClick={shOpenGroups}>Manage</EditButton>}
            </div>
            {shGroupOpen && (
              shAllGroups === null
                ? <>
                    {shGroupLoadFailed
                      ? <p role="alert" style={{ fontSize: 13, margin: '0 0 8px' }}>Could not load this combatant's groups. Nothing has changed.</p>
                      : <p role="status" style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: '0 0 8px' }}>Loading groups…</p>}
                    <div style={{ display: 'flex', gap: 8 }}>
                      {shGroupLoadFailed && <button onClick={shLoadGroups} style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '7px' }}>Try again</button>}
                      <button onClick={shCancelGroups} style={{ ...btn(), flex: 1, fontSize: 13, padding: '7px' }}>Cancel</button>
                    </div>
                  </>
                : shAllGroups.length === 0
                  ? <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>No published groups yet.</p>
                  : (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
                        {shAllGroups.map(g => (
                          <label key={g.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', padding: '4px 0' }}>
                            <input type="checkbox" disabled={shGroupSaving} checked={(shGroupIds || []).includes(g.id)}
                              onChange={e => setShGroupIds(ids => e.target.checked ? [...(ids || []), g.id] : (ids || []).filter(id => id !== g.id))}
                            />
                            {g.name}
                          </label>
                        ))}
                      </div>
                      {shGroupError && <p role="alert" style={{ fontSize: 13, margin: '0 0 6px' }}>{shGroupError}</p>}
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button onClick={shSaveGroups} disabled={shGroupSaving} style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '7px' }}>{shGroupSaving ? 'Saving…' : 'Save'}</button>
                        <button onClick={shCancelGroups} style={{ ...btn(), flex: 1, fontSize: 13, padding: '7px' }}>Cancel</button>
                      </div>
                    </>
                  )
            )}
          </div>

          {/* Hall of Fame */}
          <div>
            <div className="section-head">
              <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Hall of Fame</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {c.hall_of_fame && !shNoteEdit && (
                  <EditButton onClick={() => { setShNoteEdit(true); setShNoteVal(c.induction_note || '') }}>Edit note</EditButton>
                )}
                {c.hall_of_fame
                  ? <EditButton onClick={shRemoveHof} disabled={shHofSaving}>{shHofSaving ? '…' : 'Remove'}</EditButton>
                  : !shHofOpen && <EditButton onClick={() => setShHofOpen(true)}>Induct</EditButton>
                }
              </div>
            </div>
            {shHofError && <p role="alert" style={{ fontSize: 13, margin: '0 0 6px' }}>{shHofError}</p>}
            {/* Induction record — visible whether currently inducted or previously removed */}
            {c.inducted_at && !shNoteEdit && (
              <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 4px' }}>
                {c.hall_of_fame ? 'Inducted' : 'Previously inducted'}{' '}
                {new Date(c.inducted_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                {c.inducted_by && ` by ${c.inducted_by}`}
                {c.induction_note && ` — "${c.induction_note}"`}
                {!c.hall_of_fame && c.removed_at && (
                  <span>
                    {' · Removed '}
                    {new Date(c.removed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                    {c.removed_by && ` by ${c.removed_by}`}
                  </span>
                )}
              </p>
            )}
            {shNoteEdit && (
              <>
                <input
                  style={{ ...inp(), marginBottom: 6 }}
                  placeholder="Induction note (optional)"
                  value={shNoteVal}
                  onChange={e => setShNoteVal(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={shSaveNote} disabled={shHofSaving} style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '7px' }}>{shHofSaving ? 'Saving…' : 'Save note'}</button>
                  <button onClick={() => { setShNoteEdit(false); setShHofError('') }} style={{ ...btn(), flex: 1, fontSize: 13, padding: '7px' }}>Cancel</button>
                </div>
              </>
            )}
            {!c.hall_of_fame && shHofOpen && (
              <>
                <input
                  style={{ ...inp(), marginBottom: 6 }}
                  placeholder="Induction note (optional)"
                  value={shHofNote}
                  onChange={e => setShHofNote(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={shInduct} disabled={shHofSaving} style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '7px' }}>{shHofSaving ? 'Inducting…' : 'Confirm induction'}</button>
                  <button onClick={() => { setShHofOpen(false); setShHofNote(''); setShHofError('') }} style={{ ...btn(), flex: 1, fontSize: 13, padding: '7px' }}>Cancel</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <div className="detail-export">
        <span>Download this record</span>
        <EditButton onClick={exportText}><Download /> Text</EditButton>
        <EditButton onClick={exportJson}><Download /> JSON</EditButton>
      </div>
      </aside>
      </div>
    </Screen>
  )
}
