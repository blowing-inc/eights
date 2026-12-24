import { useLayoutEffect, useRef } from 'react'

// Turning a page keeps the old entries until the new ones arrive, so the document no longer
// shrinks and takes the reader back up. This starts them at the top of the new page.
export function useListTop(shownPage) {
  const list = useRef(null)
  const last = useRef(shownPage)
  useLayoutEffect(() => {
    if (last.current === shownPage) return
    last.current = shownPage
    if (list.current.getBoundingClientRect().top < 0) list.current.scrollIntoView()
  }, [shownPage])
  return list
}
