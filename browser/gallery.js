import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'

export default class Gallery {
  rows = []
  failures = []
  onTestEnd(test, result) {
    if (result.status !== 'passed' && result.status !== 'skipped') this.failures.push(test.titlePath().filter(Boolean).join(' / '))
    for (const attachment of result.attachments.filter(a => a.name === 'capture')) {
      const row = JSON.parse(attachment.body.toString())
      for (const type of ['expected', 'diff']) {
        const item = result.attachments.find(a => a.name === row.name + '-' + type + '.png')
        if (item?.path) {
          row[type] = row.file + '-' + type + '.png'
          copyFileSync(item.path, 'visual-gallery/' + row[type])
        }
      }
      this.rows.push(row)
    }
  }
  onEnd(result) {
    const template = readFileSync('browser/gallery.html', 'utf8')
    const data = JSON.stringify({ status: result.status, failures: this.failures, rows: this.rows }).replaceAll('<', '\\u003c')
    writeFileSync('visual-gallery/index.html', template.replace('/*DATA*/', () => data))
  }
}
