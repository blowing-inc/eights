import { useState } from 'react'
import Portrait from '../../components/Portrait.jsx'
import { addPortrait, usePortrait } from '../../portraitStore.js'
import { adminRemovePortrait } from '../../supabase.js'
import { btn } from '../../styles.js'

// Shows the current portrait with the option to remove it. The previous one, if
// any, takes its place and can be removed the same way.
export default function PortraitRemoval({ combatant }) {
  const image = usePortrait(combatant.id)
  const [confirming, setConfirming] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (!image) return null
  const isConfirming = confirming === image.id

  async function remove() {
    setSaving(true)
    setError('')
    try {
      await adminRemovePortrait(image.id)
      addPortrait({ id: image.id, combatant_id: combatant.id, removed_at: new Date().toISOString() })
      setConfirming(null)
    } catch { setError('Could not remove the image. Try again.') }
    finally { setSaving(false) }
  }

  const small = { ...btn('ghost'), padding: '3px 9px', fontSize: 12, color: 'var(--color-text-danger)', borderColor: 'var(--color-border-danger)' }
  return <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
    <Portrait name={combatant.name} image={image} size={64} alt={'Portrait of ' + combatant.name} />
    {isConfirming ? <>
      <span style={{ fontSize: 12 }}>Delete this image for everyone?</span>
      <button onClick={remove} disabled={saving} style={small}>{saving ? 'Removing…' : 'Yes, remove'}</button>
      <button onClick={() => setConfirming(null)} style={{ ...btn('ghost'), padding: '3px 9px', fontSize: 12 }}>Never mind</button>
    </> : <button aria-label={'Remove portrait of ' + combatant.name} onClick={() => setConfirming(image.id)} style={small}>Remove portrait</button>}
    {error && <p role="alert" style={{ fontSize: 12, color: 'var(--color-text-danger)', margin: 0 }}>{error}</p>}
  </div>
}
