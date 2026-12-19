// A copy of the unsaved drawing on this device, in case the tab is lost.
// It is best effort. Private windows and full disks can refuse storage.

let opening = null
function database() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('eights-portraits', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('unsaved')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  opening.catch(() => { opening = null })
  return opening
}

async function run(mode, action) {
  try {
    const db = await database()
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('unsaved', mode)
      const request = action(transaction.objectStore('unsaved'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
    })
  } catch { return undefined }
}

const key = (playerId, combatantId) => playerId + ':' + combatantId

// copy is { psd, version, at }
export const readCopy = (playerId, combatantId) => run('readonly', store => store.get(key(playerId, combatantId)))
export const writeCopy = (playerId, combatantId, copy) => run('readwrite', store => store.put(copy, key(playerId, combatantId)))
export const clearCopy = (playerId, combatantId) => run('readwrite', store => store.delete(key(playerId, combatantId)))

// Everything kept for one player, as [id, value].
export async function listCopies(playerId) {
  const prefix = key(playerId, '')
  const range = globalThis.IDBKeyRange?.bound(prefix, prefix + '\uffff')
  const [keys, values] = await Promise.all([run('readonly', store => store.getAllKeys(range)), run('readonly', store => store.getAll(range))])
  return keys && values?.length === keys.length ? keys.map((k, i) => [k.slice(prefix.length), values[i]]) : []
}
