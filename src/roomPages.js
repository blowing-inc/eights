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
    if (lastId !== null && page.some(row => row.id === lastId)) {
      throw new Error('Room pagination cursor did not advance')
    }
    rows.push(...page)
    // Guard against offline test fixtures that omit `id` on mocked room rows.
    const nextId = page[page.length - 1]?.id
    if (nextId == null) return rows
    lastId = nextId
  }
}
