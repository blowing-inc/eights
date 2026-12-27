// Keep the stable React and Supabase runtime cacheable across game updates.
// Use identical chunking in the Cloudflare build and the offline phone checks.
// Motion stays out, or every first visit would download it before joining a table.
export const build = {
  rolldownOptions: {
    output: {
      codeSplitting: {
        groups: [{ name: 'runtime', test: /[\\/]node_modules[\\/](?!(?:motion|framer-motion|motion-dom|motion-utils)[\\/])/ }],
      },
    },
  },
}
