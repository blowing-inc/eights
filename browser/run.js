// Runs Playwright inside the browser image. Results are written on the container's own disk and
// copied to the host at the end. Chromium cancels downloads that land on a folder mounted from
// Windows, which failed every test that reads a downloaded file.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// A new container's IPv6 address stays tentative (flag 0x40) for a second or two. When it settles,
// Chromium drops every request in flight with ERR_NETWORK_CHANGED. A script lost that way left
// the first page blank until its test timed out.
const addresses = '/proc/net/if_inet6'
const isSettling = () => existsSync(addresses) && readFileSync(addresses, 'utf8').split('\n')
  .some(line => parseInt(line.trim().split(/\s+/)[4], 16) & 0x40)
for (let i = 0; i < 100 && isSettling(); i++) await sleep(100)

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
