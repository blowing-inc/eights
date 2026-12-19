import { useEffect, useEffectEvent, useRef, useState } from 'react'
import Modal from './Modal.jsx'
import './PortraitEditor.css'
import { btn } from '../styles.js'
import { useUnsavedWork } from '../navigation.js'
import { getCombatant } from '../supabase.js'
import { addPortrait } from '../portraitStore.js'
import { createSaver } from '../portraitSave.js'
import { call, cardImage, openDrawing, upload } from '../portraitApi.js'
import { editingId, heldPortraits } from '../heldPortraits.js'
import { clearCopy, readCopy, writeCopy } from '../portraitRecovery.js'

const LOAD_TIMEOUT_MS = 30000
const PROBLEMS = {
  not_owner: 'Only this combatant\'s owner can draw their portrait.',
  session: 'Your session has ended. Reload Eights, then open this drawing again to restore it.',
  rate_limit: 'You have saved many times in a short while. Wait a few minutes, then try again.',
  bad_file: 'This drawing could not be accepted. Your drawing is still here.',
}
const when = time => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// Covers the screen with the Eights Portrait Editor, which runs in an iframe.
// Only drawings and the combatant's name are exchanged with it. Opening, saving
// and access all happen here. Removing the component disposes of the editor.
//
// With `hold`, the combatant is still being written. Done gives the drawing to its form
// and nothing is uploaded. hold is { id, base?, drawing?, onHold }: the form or slot, the
// saved combatant it edits, and the drawing the form already has.
export default function PortraitEditor({ combatantId, hold, name: knownName, playerId, onClose }) {
  const recordId = hold ? hold.base : combatantId
  const copyId = hold ? editingId(hold.id) : combatantId
  const frame = useRef(null)
  const saver = useRef(null)
  const files = useRef(null)
  const version = useRef(0)
  const stop = useRef(null)
  const copied = useRef(null)
  const [name, setName] = useState(knownName || '')
  const [attempt, setAttempt] = useState(0) // a new value opens a fresh editor
  const [isReady, setIsReady] = useState(false)
  const [source, setSource] = useState(null) // { version, psd?, isRestored? }
  const [view, setView] = useState({ kind: 'loading' })
  const [isDirty, setIsDirty] = useState(false)
  const [isFinished, setIsFinished] = useState(false)
  useUnsavedWork(isDirty && !isFinished, 'sheet')

  // Close only once the page knows nothing is unsaved. Otherwise it would ask
  // whether to discard a drawing that was just kept.
  const close = useEffectEvent(onClose)
  const isClosing = useRef(false)
  useEffect(() => {
    if (!isFinished || isClosing.current) return
    isClosing.current = true
    close()
  }, [isFinished])

  const post = message => frame.current.contentWindow.postMessage({ source: 'eights', ...message }, window.location.origin)

  useEffect(() => {
    if (knownName || !combatantId) return
    let active = true
    getCombatant(combatantId).then(c => { if (active && c) setName(c.name) })
    return () => { active = false }
  }, [combatantId, knownName])

  const [held] = useState(hold?.drawing)
  // The saved drawing and any unsaved copy load alongside the editor.
  useEffect(() => {
    let active = true
    async function load() {
      const copy = await readCopy(playerId, copyId)
      if (held) return [held, copy]
      if (!recordId) return [{ version: 0 }, copy]
      // A drawing from a form may still be on its way, or may have failed to save.
      const unsent = await heldPortraits.saved(playerId, recordId)
      return [await openDrawing(recordId), copy || (unsent && { ...unsent, isQueued: true })]
    }
    load().then(([saved, copy]) => {
      if (!active) return
      if (saved.error) setView({ kind: 'closed', text: PROBLEMS[saved.error] || 'Could not open the drawing. Check your connection.', canRetry: !PROBLEMS[saved.error], hasCopy: Boolean(copy) })
      else if (copy) setView({ kind: 'restore', copy, saved })
      else setSource(saved)
    })
    return () => { active = false }
  }, [attempt, recordId, copyId, held, playerId])

  const openSource = useEffectEvent(() => {
    version.current = source.version
    if (!hold) saver.current = createSaver({ call, upload }, combatantId, source.version)
    post({ type: 'open', name, psd: source.psd, isHeld: Boolean(hold) })
  })
  useEffect(() => { if (isReady && source) openSource() }, [isReady, source])

  useEffect(() => {
    if (isReady) return
    const timer = setTimeout(() => setView({ kind: 'closed', text: 'Could not load the portrait editor. Check your connection.', canRetry: true }), LOAD_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [isReady, attempt])

  useEffect(() => () => stop.current?.abort(), [])

  function reopen() {
    stop.current?.abort()
    files.current = null
    setSource(null)
    setIsReady(false)
    setIsDirty(false)
    setView({ kind: 'loading' })
    setAttempt(attempt + 1)
  }

  function startSaving() {
    stop.current?.abort()
    stop.current = new AbortController()
    return stop.current.signal
  }

  async function send({ signal = startSaving(), ...options } = {}) {
    const isSubmission = Boolean(files.current.png)
    setView({ kind: 'saving', isSubmission })
    const result = await saver.current(files.current, { signal, ...options })
    if (signal.aborted) return
    if (result.error === 'conflict') return setView({ kind: 'conflict', version: result.version ?? 0, updatedAt: result.updatedAt })
    if (result.error) return setView({ kind: 'failed', text: PROBLEMS[result.error] || 'Could not save. Your drawing is still here.' })
    version.current = result.version
    if (result.portrait) addPortrait(result.portrait)
    setIsDirty(false)
    await Promise.all([clearCopy(playerId, copyId), heldPortraits.dropQueued(playerId, combatantId)])
    if (!signal.aborted) setView({ kind: 'saved', isSubmission })
  }

  async function receive(data) {
    if (data.type === 'changed') {
      if (data.opened) {
        setIsDirty(Boolean(source.isRestored))
        return setView({ kind: 'drawing' })
      }
      setIsDirty(true)
      if (data.psd) await writeCopy(playerId, copyId, { psd: data.psd, version: version.current, at: Date.now() })
      if (data.isRequested) copied.current?.()
    } else if (data.type === 'save' || data.type === 'submit') {
      writeCopy(playerId, copyId, { psd: data.psd, version: version.current, at: Date.now() })
      setIsDirty(true)
      setView({ kind: 'saving', isSubmission: data.type === 'submit' })
      const signal = startSaving()
      try {
        files.current = { psd: data.psd, png: data.type === 'submit' ? await cardImage(data.png) : undefined }
      } catch {
        return setView({ kind: 'failed', text: 'Could not prepare the image. Your drawing is still here.', cannotRetry: true })
      }
      if (signal.aborted) return
      if (!hold) return send({ signal })
      await hold.onHold({ ...files.current, version: version.current })
      await clearCopy(playerId, copyId)
      setIsFinished(true)
    } else if (data.type === 'cancel') cancel()
    else if (data.type === 'error') {
      setView(data.fatal ? { kind: 'closed', text: 'This drawing could not be opened.', canRetry: true }
        : { kind: 'failed', text: 'Could not prepare the drawing. Try again.', cannotRetry: true })
    }
  }

  const onMessage = useEffectEvent(event => {
    if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return
    if (event.data?.source !== 'eights-portrait') return
    if (event.data.type === 'ready') setIsReady(true)
    else if (source && !isFinished) receive(event.data)
  })
  useEffect(() => {
    const listen = event => onMessage(event)
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [])

  const keep = useEffectEvent(event => {
    if (!isDirty) return
    event.detail.push(new Promise(resolve => { copied.current = resolve }))
    post({ type: 'copy' })
  })
  useEffect(() => {
    const listen = event => keep(event)
    window.addEventListener('eights:keep', listen)
    return () => window.removeEventListener('eights:keep', listen)
  }, [])

  async function cancel() {
    if (view.kind === 'saving') return stopSaving()
    if (isDirty) {
      if (!window.confirm('Discard your unsaved drawing?')) return
      await clearCopy(playerId, copyId)
    }
    setIsFinished(true)
  }

  // The save may already have arrived. The next one checks before continuing.
  function stopSaving() {
    stop.current?.abort()
    setView({ kind: 'drawing' })
  }

  async function discardCopy() {
    const { saved, copy } = view
    await (copy.isQueued ? heldPortraits.dropQueued(playerId, recordId) : clearCopy(playerId, copyId))
    setView({ kind: 'loading' })
    setSource(saved)
  }

  async function loadSaved() {
    await clearCopy(playerId, copyId)
    reopen()
  }

  const isDrawing = view.kind === 'drawing'
  const action = (label, onClick, variant) =>
    <button type="button" onClick={onClick} style={btn(variant)}>{label}</button>
  const keepDrawing = variant => action('Back to drawing', () => setView({ kind: 'drawing' }), variant)

  const panels = {
    loading: () => <><p role="status">Opening the portrait editor...</p>{action('Cancel', onClose)}</>,
    restore: () => <>
      <h2>Restore your drawing?</h2>
      <p>This device has an unsaved drawing of {name || 'this combatant'} from {when(view.copy.at)}.</p>
      {action('Restore it', () => {
        setSource({ psd: view.copy.psd, version: view.copy.version, isRestored: true })
        setView({ kind: 'loading' })
      }, 'primary')}
      {action(view.saved.psd ? 'Discard it and open the saved one' : 'Discard it and start again', discardCopy)}
      {action('Not now', onClose)}
    </>,
    saving: () => <><p role="status">{hold ? 'Keeping your drawing...' : view.isSubmission ? 'Submitting your portrait...' : 'Saving your drawing...'}</p>{action('Stop', stopSaving)}</>,
    saved: () => <>
      <h2>{view.isSubmission ? 'Portrait submitted' : 'Saved for later'}</h2>
      <p role="status">{view.isSubmission ? 'Everyone can see it now.' : 'Only you can open this drawing. Submit it when you want others to see it.'}</p>
      {action('Done', onClose, 'primary')}
      {action('Keep drawing', () => setView({ kind: 'drawing' }))}
    </>,
    failed: () => <>
      <h2>Not saved</h2>
      <p role="alert">{view.text}</p>
      {!view.cannotRetry && action('Try again', () => send(), 'primary')}
      {keepDrawing(view.cannotRetry ? 'primary' : undefined)}
    </>,
    conflict: () => <>
      <h2>A newer drawing is saved</h2>
      <p role="alert">{view.updatedAt ? 'It was saved on another device or tab on ' + when(view.updatedAt) + '. ' : ''}Your drawing is still here and has not been saved.</p>
      {action('Replace it with mine', () => send({ replace: view.version }), 'primary')}
      {action('Discard mine and open the saved one', loadSaved)}
      {keepDrawing()}
    </>,
    closed: () => <>
      <h2>Drawing unavailable</h2>
      <p role="alert">{view.text}{view.hasCopy && ' Your unsaved drawing is still on this device.'}</p>
      {view.canRetry && action('Try again', reopen, 'primary')}
      {action('Close', onClose)}
    </>,
  }

  return <Modal label={'Draw ' + (name || 'portrait')} onDismiss={() => ['saving', 'drawing'].includes(view.kind) ? cancel() : onClose()}>
    <div className="portrait-editor">
      <iframe key={attempt} ref={frame} title="Eights Portrait Editor" src="/portrait-editor/index.html" inert={!isDrawing} />
      {!isDrawing && <div className="portrait-editor-cover"><section>{panels[view.kind]()}</section></div>}
    </div>
  </Modal>
}
