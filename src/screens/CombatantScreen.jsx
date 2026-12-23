import { confirmLeave, useUnsavedWork } from '../navigation.js'
import { useState } from 'react'
import Screen from '../components/Screen.jsx'
import { EditButton, RecordStats } from '../components/Detail.jsx'
import { btn, inp, sectionTitle } from '../styles.js'
import LivePortrait from '../components/LivePortrait.jsx'
import { sset } from '../supabase.js'
import { canEditCombatant } from '../gameLogic.js'

export default function CombatantScreen({ room, combatant, playerId, onBack, onViewCombatant }) {
  const [savedRoom, setSavedRoom] = useState(room)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [c, setC] = useState(combatant)
  const [editBio, setEditBio] = useState(false)
  const [bio, setBio] = useState(combatant.bio || '')
  useUnsavedWork(editBio && bio !== (c.bio || ''))
  const owner = room?.players.find(p => p.id === c.ownerId)
  const canEdit = canEditCombatant(c.ownerId, playerId, room?.host)

  async function saveBio() {
    if (!room) return
    const updated = { ...savedRoom, combatants: { ...savedRoom.combatants } }
    updated.combatants[c.ownerId] = updated.combatants[c.ownerId].map(x => x.id === c.id ? { ...x, bio } : x)
    setSaving(true)
    setError('')
    try {
      await sset('room:' + room.id, updated)
      setSavedRoom(updated)
      setC({ ...c, bio })
      setEditBio(false)
    } catch {
      setError('Bio could not be saved. Your changes are still here.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Screen title={c.name} onBack={onBack}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: '1.5rem', overflowWrap: 'anywhere' }}>
        <LivePortrait combatantId={c.id} name={c.name} alt={'Portrait of ' + c.name} size={128} />
        <div style={{ minWidth: 0 }}>
          <p style={{ fontSize: 'var(--text-md)', color: 'var(--color-text-secondary)', margin: 0 }}>Created by {owner?.name || 'unknown'}</p>
        </div>
      </div>
      <RecordStats record={c} />
      <div style={{ marginBottom: '1.5rem' }}>
        <div className="section-head">
          <h3 style={{ ...sectionTitle, margin: 0 }}>Bio</h3>
          {canEdit && !editBio && <EditButton onClick={() => setEditBio(true)} />}
        </div>
        {editBio ? (
          <>
            {error && <p role="alert">{error}</p>}
            <textarea disabled={saving} style={{ ...inp(), width: '100%', resize: 'vertical', height: 80 }} value={bio} onChange={e => setBio(e.target.value)} />
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button style={btn('primary')} disabled={saving} onClick={saveBio}>Save</button>
              <button style={btn()} onClick={() => { if (confirmLeave()) { setBio(c.bio || ''); setEditBio(false) } }}>Cancel</button>
            </div>
          </>
        ) : (
          <p style={{ color: c.bio ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', fontSize: 'var(--text-md)', lineHeight: 1.5, margin: 0 }}>{c.bio || 'No bio yet.'}</p>
        )}
      </div>
      {c.trapTarget && (room?.phase === 'ended' || room?.rounds?.some(r => r.combatants?.some(x => x.id === c.trapTarget.targetId))) && (
        <div style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ ...sectionTitle, margin: '0 0 8px' }}>Trap</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Set as trap for</span>
            {(() => {
              // Find the target combatant in room data so we can navigate to it
              const targetCombatant = room
                ? Object.values(room.combatants || {}).flat().find(x => x.id === c.trapTarget.targetId)
                : null
              return (
                <button
                  onClick={() => targetCombatant && onViewCombatant?.(targetCombatant)}
                  disabled={!targetCombatant || !onViewCombatant}
                  style={{ fontSize: 13, padding: '3px 10px', background: 'var(--color-background-danger)', color: 'var(--color-text-danger)', border: '1px solid var(--color-border-danger)', borderRadius: 99, cursor: targetCombatant && onViewCombatant ? 'pointer' : 'default' }}
                >
                  🪤 {c.trapTarget.targetName}
                </button>
              )
            })()}
            <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>({c.trapTarget.targetOwnerName})</span>
          </div>
          <div style={{ marginTop: 6, fontSize: 12, color: c.trapTriggered ? 'var(--color-text-success)' : 'var(--color-text-tertiary)' }}>
            {c.trapTriggered ? '✓ Trap sprung' : 'Trap never triggered'}
          </div>
        </div>
      )}

      {(c.battles || []).length > 0 && (
        <div>
          <h3 style={{ ...sectionTitle, margin: '0 0 10px' }}>Round record</h3>
          {c.battles.map((b, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--surface-card)', borderRadius: 'var(--border-radius-md)', marginBottom: 6, border: '1px solid var(--color-border-tertiary)' }}>
              <span style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>vs {b.opponent}</span>
              <span style={{ fontSize: 13, fontWeight: 500, color: b.result === 'win' ? 'var(--color-text-success)' : 'var(--color-text-danger)' }}>{b.result}</span>
            </div>
          ))}
        </div>
      )}
    </Screen>
  )
}
