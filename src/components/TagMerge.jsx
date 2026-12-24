import { useState } from 'react'
import { btn, inp, lbl, sectionTitle } from '../styles.js'

// merge(from, into) resolves to the number of records changed.
export default function TagMerge({ merge }) {
  const [oldTag, setOldTag] = useState('')
  const [newTag, setNewTag] = useState('')
  const [merging, setMerging] = useState(false)
  const [result, setResult] = useState(null)
  const from = oldTag.trim().toLowerCase()
  const into = newTag.trim().toLowerCase()
  const ready = from && into && from !== into && !merging

  async function submit(event) {
    event.preventDefault()
    if (!ready) return
    setMerging(true)
    setResult(null)
    try {
      const count = await merge(from, into)
      setResult({ tone: count > 0 ? 'success' : 'secondary', text: count > 0
        ? `Merged "${from}" into "${into}" across ${count} record${count === 1 ? '' : 's'}.`
        : `No records found with tag "${from}".` })
      if (count > 0) { setOldTag(''); setNewTag('') }
    } catch (error) {
      setResult({ tone: 'danger', text: error.message || 'Tag merge failed.' })
    } finally {
      setMerging(false)
    }
  }

  return (
    <form className="tool-form" onSubmit={submit}>
      <h3 style={{ ...sectionTitle, margin: 0 }}>Merge tags</h3>
      <p>Replaces one tag with another across all combatants, arenas and groups. Use it for typos and duplicates.</p>
      <div className="tool-fields">
        <label style={{ ...lbl, marginBottom: 0 }}>Replace
          <input style={{ ...inp(), margin: '6px 0 0' }} placeholder="e.g. spoooky" value={oldTag} onChange={e => setOldTag(e.target.value)} />
        </label>
        <label style={{ ...lbl, marginBottom: 0 }}>With
          <input style={{ ...inp(), margin: '6px 0 0' }} placeholder="e.g. spooky" value={newTag} onChange={e => setNewTag(e.target.value)} />
        </label>
        <button disabled={!ready} style={btn('primary')}>{merging ? 'Merging…' : 'Merge'}</button>
      </div>
      {result && <p role="status" style={{ color: `var(--color-text-${result.tone})` }}>{result.text}</p>}
    </form>
  )
}
