import react from '@vitejs/plugin-react'

const stack = process.env.EIGHTS_STACK
const target = 'http://supabase_kong_' + stack + ':8000'
export default {
  plugins: [react()],
  server: stack ? { proxy: {
    '/rest/v1': { target, changeOrigin: true },
    '/realtime/v1': { target, changeOrigin: true, ws: true },
  } } : {},
}
