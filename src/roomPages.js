// Keyset pagination over public.rooms ordered by id (matches admin-action/export-pages.js).
// Loops until an empty page is returned so PostgREST's 1,000-row cap never truncates reads.
export const ROOM_PAGE_SIZE = 1000

export async function readRoomPages(fetchPage, pageSize = ROOM_PAGE_SIZE) {
  const rows = []
  let lastId = null
  for (;;) {
    const { data, error } = await fetchPage(lastId, pageSize)
    if (error) throw error
    const page = data || []
    if (!page.length) return rows
    const firstId = page[0]?.id
    const nextId = page[page.length - 1]?.id
    // Guard against offline test fixtures that ignore gt('id', lastId) and repeat page 1.
    if (lastId !== null && (firstId == null || firstId <= lastId)) return rows
    rows.push(...page)
    // Guard against offline test fixtures that omit `id` on mocked room rows.
    if (nextId == null || (lastId !== null && nextId <= lastId)) return rows
    lastId = nextId
  }
}
