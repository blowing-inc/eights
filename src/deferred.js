// Parts of the app that download when they are first needed. A failed download is
// forgotten, so the next attempt asks the server again instead of repeating the failure.
const failures = new WeakSet()

export function onDemand(load) {
  let request
  return () => request ??= Promise.resolve().then(load).catch(reason => {
    request = undefined
    const failure = reason instanceof Error ? reason : new Error(String(reason))
    failures.add(failure)
    throw failure
  })
}

// Tells a missing download apart from a fault in the downloaded code, which must
// still reach the app's error screen.
export const isLoadFailure = error => failures.has(error)
