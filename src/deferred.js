// Parts of the app that download when they are first needed. A failed download is
// forgotten, so the next attempt asks the server again instead of repeating the failure.
export function onDemand(load) {
  let request
  return () => request ??= Promise.resolve().then(load).catch(error => {
    request = undefined
    throw error
  })
}
