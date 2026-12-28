import { useRef } from 'react'

// Returns a function that runs an action and ignores any other until it finishes.
// A double tap would otherwise save twice, and the second save would clash with the first.
export function useOneAtATime() {
  const isBusy = useRef(false)
  return async action => {
    if (isBusy.current) return
    isBusy.current = true
    try {
      await action()
    } finally {
      isBusy.current = false
    }
  }
}
