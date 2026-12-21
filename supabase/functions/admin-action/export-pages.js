// Read each page after the last id seen, including the final empty page.
export async function readExportPages(db, table, columns, pageSize) {
  const rows = []
  let lastId = null
  for (;;) {
    let query = db.from(table).select(columns).order('id').limit(pageSize)
    if (lastId !== null) query = query.gt('id', lastId)
    const { data, error } = await query
    if (error) throw error
    if (!data.length) return rows
    rows.push(...data)
    lastId = data[data.length - 1].id
  }
}
