// Deletes files the database no longer uses. Safe to repeat and to run at the same time elsewhere:
// a file stays queued until a delete succeeds. A failure here never fails the request.

// deno-lint-ignore no-explicit-any
export async function emptyTrash(db: any) {
  try {
    let deleted: { bucket: string; path: string }[] = []
    for (let batch = 0; batch < 5; batch++) {
      const { data: files, error } = await db.rpc('eights_portrait_trash', { p_deleted: deleted })
      if (error) throw error
      if (!files.length) return
      deleted = []
      for (const bucket of new Set<string>(files.map((f: { bucket: string }) => f.bucket))) {
        const paths = files.filter((f: { bucket: string }) => f.bucket === bucket).map((f: { path: string }) => f.path)
        const { error } = await db.storage.from(bucket).remove(paths)
        if (error) throw error
        deleted.push(...paths.map((path: string) => ({ bucket, path })))
      }
    }
    await db.rpc('eights_portrait_trash', { p_deleted: deleted })
  } catch (e) {
    console.error('Portrait cleanup will be retried:', e)
  }
}
