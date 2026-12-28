import { relative } from 'node:path'
import { build } from '../vite.build.js'
import react from '@vitejs/plugin-react'

const stack = process.env.EIGHTS_STACK
const target = 'http://supabase_kong_' + stack + ':8000'
// A test can hold or block the download of one screen, so each is served under the path of its source.
const chunkFileNames = ({ facadeModuleId: id }) =>
  id?.includes('/src/') ? relative(process.cwd(), id) + '.js' : 'assets/[name]-[hash].js'
const { rolldownOptions: options } = build
export default {
  build: process.env.EIGHTS_PERF ? build : { ...build, rolldownOptions: { ...options, output: { ...options.output, chunkFileNames } } },
  plugins: [react()],
  server: stack ? { proxy: {
    '/rest/v1': { target, changeOrigin: true },
    '/storage/v1': { target, changeOrigin: true },
    '/functions/v1': { target, changeOrigin: true },
    '/realtime/v1': { target, changeOrigin: true, ws: true },
  } } : {},
}
