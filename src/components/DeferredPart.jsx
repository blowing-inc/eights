import { Component, Suspense, lazy, useState } from 'react'
import Modal from './Modal.jsx'
import { isLoadFailure, onDemand } from '../deferred.js'

// The room lives on the server, so trying again loses nothing. Reload covers a
// new release that replaced the files this page was asking for.
class LoadBoundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  retry = () => {
    this.props.onRetry()
    this.setState({ error: null })
  }
  render() {
    const { error } = this.state
    const { onClose } = this.props
    if (!error) return this.props.children
    if (!isLoadFailure(error)) throw error
    const notice = <div role="alert" className="page-status">Could not load this part of Eights. Check your connection and try again.{' '}
      <button onClick={this.retry}>Try again</button>{' '}
      <button onClick={() => window.location.reload()}>Reload Eights</button>
      {onClose && <>{' '}<button onClick={onClose}>Close</button></>}</div>
    // A sheet opens over the page, so its failure must too. Below the page nobody would see it.
    return onClose ? <Modal label="Could not load" onDismiss={onClose}>{notice}</Modal> : notice
  }
}

const loading = <p className="page-status" role="status">Loading...</p>

// Keeps a screen or sheet out of the first download. `pick` chooses a named export.
// A sheet shows nothing while it downloads and is dismissed through its onClose.
export function deferred(load, { pick = module => module.default, isSheet = false } = {}) {
  const current = { Part: null, Loaded: null }
  const request = onDemand(() => load().then(module => {
    current.Loaded = pick(module)
    return { default: current.Loaded }
  }))
  current.Part = lazy(request)
  // A rejected lazy part stays rejected, so a retry needs a fresh one.
  const retry = () => { current.Part = lazy(request) }
  function DeferredPart(props) {
    // A lazy part suspends once even when its code is here, and React then holds the
    // screen back for its fallback delay. A part already downloaded shows at once.
    const [Part, setPart] = useState(() => current.Loaded || current.Part)
    const onRetry = () => {
      retry()
      setPart(() => current.Part)
    }
    return <LoadBoundary onRetry={onRetry} onClose={isSheet ? props.onClose : undefined}>
      <Suspense fallback={isSheet ? null : loading}><Part {...props} /></Suspense></LoadBoundary>
  }
  // Warms the download in the background and settles when it is over. A failure
  // waits for the part to be shown.
  DeferredPart.preload = () => request().then(() => {}, () => {})
  return DeferredPart
}
