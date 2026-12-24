// Turns words a person typed into database search patterns, so punctuation in a name is
// searched for and never read as an instruction.

// Matches the text itself, in any case. Postgres reads % and _ as wildcards and \ as an escape.
// The API still reads * as a wildcard, and nothing can escape that.
export const matching = text => text.replace(/[\\%_]/g, '\\$&')

export const containing = text => `%${matching(text)}%`

// For .or(), where a comma or a bracket would otherwise end the condition.
export function anyContaining(columns, text) {
  const quoted = `"${containing(text).replace(/["\\]/g, '\\$&')}"`
  return columns.map(column => `${column}.ilike.${quoted}`).join(',')
}
