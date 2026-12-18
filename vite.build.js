// Keep the stable React and Supabase runtime cacheable across game updates.
// Use identical chunking in the Cloudflare build and the offline phone checks.
export const build = {
  rolldownOptions: {
    output: {
      codeSplitting: {
        groups: [{ name: 'runtime', test: /[\\/]node_modules[\\/]/ }],
      },
    },
  },
}
