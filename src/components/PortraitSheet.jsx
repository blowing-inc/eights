import { Suspense, lazy } from 'react'
import Modal from './Modal.jsx'

const PortraitEditor = lazy(() => import('./PortraitEditor.jsx').catch(() => ({ default: Unavailable })))

// A missing editor must not take the game down with it.
function Unavailable({ onClose }) {
  return <Modal label="Portrait editor" onDismiss={onClose}>
    <div role="alert" className="page-status">Could not load the portrait editor. Check your connection, then reload Eights.{' '}
      <button onClick={onClose}>Close</button></div>
  </Modal>
}

// Loads the editor only when a player opens it.
export default function PortraitSheet(props) {
  return <Suspense fallback={<p className="page-status" role="status">Loading...</p>}><PortraitEditor {...props} /></Suspense>
}
