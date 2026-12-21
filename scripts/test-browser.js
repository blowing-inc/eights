import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const version = JSON.parse(readFileSync('package.json')).devDependencies['@playwright/test']
const update = process.argv.includes('--update-snapshots')
if (update && process.env.CI) throw new Error('Review screenshot updates locally')
const node = readFileSync('.nvmrc', 'utf8').trim()
const image = 'eights-browser:local'
const build = spawnSync('docker', ['build', '-f', 'browser/Dockerfile', '-t', image,
  '--build-arg', 'NODE_VERSION=' + node, '--build-arg', 'PLAYWRIGHT_VERSION=' + version, '.'], { stdio: 'inherit' })
if (build.error) throw build.error
if (build.status !== 0) process.exit(build.status ?? 1)
const project = process.env.EIGHTS_STACK
const a11y = process.argv[2] === '--a11y'
const perf = process.argv[2] === '--perf'
const visual = process.argv[2] === '--visual'
if (project && !/^eights-test-[a-f0-9]{8}-[a-f0-9]{3}$/.test(project)) throw new Error('Expected an isolated test stack')
const args = ['run', '--rm', '--network', project ? 'supabase_network_' + project : 'none', '--shm-size=1g']
if (project) args.push('-e', 'EIGHTS_STACK', '-e', 'EIGHTS_STORAGE', '-e', 'SUPABASE_ANON_KEY', '-e', 'EIGHTS_TEST_ADMIN_PIN')
if (a11y) args.push('-e', 'EIGHTS_A11Y=1')
if (perf) {
  mkdirSync('performance-results', { recursive: true })
  args.push('-e', 'EIGHTS_PERF=1', '-v', resolve('performance-results') + ':/app/performance-results')
}
if (visual) {
  mkdirSync('visual-gallery', { recursive: true })
  args.push('-e', 'EIGHTS_VISUAL=1', '-v', resolve('visual-gallery') + ':/app/visual-gallery')
}
for (const path of ['test-results', 'playwright-report', 'browser/baselines']) {
  mkdirSync(path, { recursive: true })
}
// Only mount the frontend and fixtures. Never pass through local credentials.
for (const path of ['src', 'public', 'index.html', 'vite.build.js', 'browser', 'playwright.config.js']) {
  args.push('-v', resolve(path) + ':/app/' + path + ':ro')
}
args.push('-v', resolve('test-results') + ':/app/test-results-host')
for (const path of ['playwright-report', ...(update ? ['browser/baselines'] : [])]) {
  args.push('-v', resolve(path) + ':/app/' + path)
}
args.push('--entrypoint', 'node', image, 'browser/run.js', ...process.argv.slice(a11y || visual || perf ? 3 : 2))
const result = spawnSync('docker', args, { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
