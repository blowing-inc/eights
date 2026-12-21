// Runs Playwright inside the browser image. Results are written on the container's own disk and
// copied to the host at the end. Chromium cancels downloads that land on a folder mounted from
// Windows, which failed every test that reads a downloaded file.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const local = 'test-results', shared = 'test-results-host'
const child = spawn('node_modules/.bin/playwright', ['test', ...process.argv.slice(2)], { stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('error', error => { throw error })
child.on('close', code => {
  mkdirSync(shared, { recursive: true })
  for (const name of readdirSync(shared)) rmSync(join(shared, name), { recursive: true, force: true })
  if (existsSync(local)) cpSync(local, shared, { recursive: true })
  process.exitCode = code ?? 1
})
