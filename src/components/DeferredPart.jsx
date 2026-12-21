import { useEffect, useState } from 'react'
import Modal from './Modal.jsx'
import { onDemand } from '../deferred.js'

// Keeps a screen or sheet out of the first download. `pick` chooses a named export.
// A sheet shows nothing while it downloads and is dismissed through its onClose.
// This is not React.lazy, which holds a finished screen back for about 300 ms once
// its loading text has shown. That is long enough to notice when reopening a game.
export function deferred(load, { pick = module => module.default, isSheet = false } = {}) {
  let Loaded = null
  const request = onDemand(() => load().then(module => { Loaded = pick(module) }))
  function DeferredPart(props) {
    const [Part, setPart] = useState(() => Loaded)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (Part || failed) return
      let active = true
      request().then(() => { if (active) setPart(() => Loaded) }, () => { if (active) setFailed(true) })
      return () => { active = false }
    }, [Part, failed])
    if (Part) return <Part {...props} />
    if (!failed) return isSheet ? null : <p className="page-status" role="status">Loading...</p>
    // The room lives on the server, so trying again loses nothing. Reload covers a
    // new release that replaced the files this page was asking for.
    const notice = <div role="alert" className="page-status">Could not load this part of Eights. Check your connection and try again.{' '}
      <button onClick={() => setFailed(false)}>Try again</button>{' '}
      <button onClick={() => window.location.reload()}>Reload Eights</button>
      {isSheet && <>{' '}<button onClick={props.onClose}>Close</button></>}</div>
    // A sheet opens over the page, so its failure must too. Below the page nobody would see it.
    return isSheet ? <Modal label="Could not load" onDismiss={props.onClose}>{notice}</Modal> : notice
  }
  // Warms the download in the background and settles when it is over. A failure
  // waits for the part to be shown.
  DeferredPart.preload = () => request().then(() => {}, () => {})
  return DeferredPart
}
