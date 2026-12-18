import { useLayoutEffect, useRef } from 'react'

// Native modal focus containment, Escape and focus return to the opener.
export default function Modal({ label, onDismiss, children }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} aria-label={label} className="sheet-dialog"
      onCancel={event => { event.preventDefault(); onDismiss() }}>
      {children}
    </dialog>
  )
}
