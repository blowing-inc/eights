// Rebuilds public/portrait-editor from the pinned Klecks commit. See README.md.
//
//   node portrait-editor/build.js                       build and replace the committed copy
//   node portrait-editor/build.js --out <dir>           build somewhere else
//   node portrait-editor/build.js --klecks <checkout>   take the commit from a local clone
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const KLECKS = 'https://github.com/bitbof/klecks.git'
const COMMIT = 'b86ba7d0edb2c48ad21ca58aae4775fccf329632'
// Files for Klecks features the portrait page cannot reach: the text tool, other languages
// and the license dialog. LICENSES.txt carries the notices instead.
const UNUSED = /\.woff2$|^(font-)?licenses\.|^[a-z]{2}(-[A-Z]{2})?\.[0-9a-f]+\.js$/
const BUNDLED = ['ag-psd', 'pako', 'base64-js', 'polygon-clipping', 'transformation-matrix', 'buffer', 'ieee754', 'robust-predicates']

const { values } = parseArgs({ options: { out: { type: 'string' }, klecks: { type: 'string' } } })
const here = import.meta.dirname
const out = resolve(values.out || join(here, '../public/portrait-editor'))
const work = mkdtempSync(join(tmpdir(), 'eights-portrait-editor-'))
const run = (command, ...args) => execFileSync(command, args, {
  cwd: work, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' },
})

try {
  run('git', 'init', '--quiet')
  run('git', 'fetch', '--quiet', '--depth', '1', values.klecks ? resolve(values.klecks) : KLECKS, COMMIT)
  run('git', 'checkout', '--quiet', 'FETCH_HEAD')
  run('git', 'apply', join(here, 'klecks.patch'))
  cpSync(join(here, 'src'), join(work, 'src/app/script/portrait'), { recursive: true })
  cpSync(join(here, 'src/portrait.html'), join(work, 'src/index-portrait.html'))
  rmSync(join(work, 'src/app/script/portrait/portrait.html'))

  run('npm', 'ci', '--include=dev', '--no-audit', '--no-fund')
  run('npm', 'run', 'icon:build')
  run('npm', 'run', 'lang:build')
  run('npx', 'parcel', 'build', 'src/index-portrait.html', '--public-url', '.', '--no-source-maps', '--no-cache', '--dist-dir', 'built')

  const built = join(work, 'built')
  for (const name of readdirSync(built)) if (UNUSED.test(name)) rmSync(join(built, name))
  cpSync(join(built, 'index-portrait.html'), join(built, 'index.html'))
  rmSync(join(built, 'index-portrait.html'))

  const { LICENSES } = await import('file://' + join(work, 'src/app/script/klecks/ui/modals/licenses-dialog/licenses.ts'))
  const notice = name => ['LICENSE', 'LICENSE.md'].map(file => join(work, 'node_modules', name, file)).find(existsSync)
  writeFileSync(join(built, 'LICENSES.txt'), [
    'Eights Portrait Editor\n\nA modified build of Klecks (https://github.com/bitbof/klecks), commit ' + COMMIT +
      '.\nIt is not affiliated with or endorsed by the Klecks or Kleki projects.',
    'Klecks\n\n' + readFileSync(join(work, 'LICENSE'), 'utf8'),
    ...LICENSES.map(item => item.full.replace(/<a href="([^"]+)".*?<\/a>/g, '$1')),
    ...BUNDLED.filter(name => name !== 'ag-psd').map(name => name + '\n\n' + readFileSync(notice(name), 'utf8')),
  ].map(text => text.trim()).join('\n\n' + '-'.repeat(72) + '\n\n') + '\n')

  rmSync(out, { recursive: true, force: true })
  cpSync(built, out, { recursive: true })
  console.error('Built ' + readdirSync(out).length + ' files in ' + out)
} finally {
  rmSync(work, { recursive: true, force: true })
}
