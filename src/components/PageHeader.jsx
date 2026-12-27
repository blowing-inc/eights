import { ArrowLeft } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { createPortal } from 'react-dom'

const HeaderTarget = createContext(null)

export function PageHeader({ account, children }) {
  const [target, setTarget] = useState(null)
  return <>
    <header className="page-header">
      <div className="page-actions" ref={setTarget} />
      {account}
    </header>
    <HeaderTarget.Provider value={target}>{children}</HeaderTarget.Provider>
  </>
}

// Keep each screen's own navigation callback, including local steps and leave prompts.
export function PageAction({ children }) {
  const target = useContext(HeaderTarget)
  return target ? createPortal(children, target) : null
}

export function PageBack({ onClick, home }) {
  return <PageAction><button type="button" className="page-back" onClick={onClick}>
    <ArrowLeft /> {home ? 'Home' : 'Back'}
  </button></PageAction>
}

// Labeled, because a code can spell a real word.
export function PageRoomCode({ code }) {
  return <PageAction><p className="page-room-code"><span>Room code</span> <strong>{code}</strong></p></PageAction>
}
