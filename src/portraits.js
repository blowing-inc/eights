// Which portrait to show, and when. Rows come from combatant_portraits.

// Rows can arrive from a fetch and from Realtime in any order. An image never
// changes after submission and a removal is never undone.
export function mergePortraits(list, rows) {
  const byId = new Map(list.map(row => [row.id, row]))
  for (const row of rows) {
    const known = byId.get(row.id)
    byId.set(row.id, { ...known, ...row, removed_at: known?.removed_at || row.removed_at || null })
  }
  return [...byId.values()].sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at))
}

// Returns { image, label, other }. Without a resolved round, the latest image
// has no label. A resolved round shows the last image submitted by then. `other`
// is the current image, offered only when it is a different one. A round older
// than the first portrait shows the current one labeled Now.
// Only the server's time is compared. resolvedAt comes from a player's device,
// whose clock may be wrong. A round without serverResolvedAt was resolved before
// portraits existed.
export function choosePortrait(list, round) {
  const shown = (list || []).filter(row => !row.removed_at)
  const now = shown.at(-1)
  if (!now) return null
  if (!round?.winner && !round?.draw) return { image: now }
  const then = shown.findLast(row => Date.parse(row.submitted_at) <= round.serverResolvedAt)
  if (!then) return { image: now, label: 'Now' }
  return then === now ? { image: now } : { image: then, label: 'Then', other: now }
}

// The server caps how many rows one response holds, and that cap is a project
// setting. Follow its reported total instead of assuming a page size.
// getPage(from) resolves to { data, count, error }.
export async function readEveryPage(getPage) {
  const rows = []
  for (;;) {
    const { data, count, error } = await getPage(rows.length)
    if (error) return { rows, error }
    rows.push(...data)
    if (!data.length || rows.length >= (count ?? 0)) return { rows }
  }
}
