import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// Drives the committed editor build through the same iframe and messages Eights uses.
const host = `<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0}iframe{border:0;position:fixed;inset:0;width:100%;height:100%}</style><script>
  window.heard = []
  addEventListener('message', event => { if (event.source === frames[0]) heard.push(event.data) })
  function open(psd) { heard.length = 0; document.querySelector('iframe')?.remove()
    const frame = document.createElement('iframe'); frame.src = '/portrait-editor/index.html'; document.body.append(frame)
    const timer = setInterval(() => { if (!heard.some(m => m.type === 'ready')) return; clearInterval(timer)
      frame.contentWindow.postMessage({ source: 'eights', type: 'open', name: 'Sir Reginald', psd }, location.origin) }, 5) }
  async function pixels(blob) { const image = await createImageBitmap(blob); const c = document.createElement('canvas')
    c.width = image.width; c.height = image.height; const x = c.getContext('2d'); x.drawImage(image, 0, 0)
    return { width: c.width, height: c.height, data: x.getImageData(0, 0, c.width, c.height).data } }
</script>`

test.beforeEach(async ({ page }) => {
  const missing = []
  page.on('response', response => { if (response.status() >= 400) missing.push(response.url()) })
  page.on('pageerror', error => missing.push(error.message))
  page.missing = missing
  await page.route('**/portrait-host', route => route.fulfill({ contentType: 'text/html', body: host }))
  await page.goto('/portrait-host')
})
test.afterEach(({ page }) => expect(page.missing).toEqual([]))

const editor = page => page.frameLocator('iframe')
const heard = (page, type) => page.waitForFunction(type => window.heard.findLast(m => m.type === type), type)
async function openEditor(page) {
  await page.evaluate(() => window.open())
  await page.waitForFunction(() => window.heard.some(m => m.opened))
}
async function canvas(page) {
  const box = await editor(page).locator('#stage').boundingBox()
  return { ...box, cx: box.x + box.width / 2, cy: box.y + box.height / 2, r: Math.min(box.width, box.height) / 2 }
}
async function circle(page, box, x, y, radius) {
  const at = i => [box.cx + box.r * (x + radius * Math.cos(i / 24 * Math.PI)), box.cy + box.r * (y + radius * Math.sin(i / 24 * Math.PI))]
  await page.mouse.move(...at(0)); await page.mouse.down()
  for (let i = 1; i <= 49; i++) await page.mouse.move(...at(i))
  await page.mouse.up()
}
const tool = (page, name) => editor(page).getByRole('button', { name, exact: true })

test('draw, fill and submit, then reopen with the same layers', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  await circle(page, box, 0, 0, .6)
  await tool(page, 'Red').click()
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx, box.cy)
  await tool(page, 'Yellow').click()
  await page.mouse.click(box.cx - box.r * .85, box.cy - box.r * .85)
  await page.screenshot({ path: info.outputPath('drawn.png') })
  await tool(page, 'Submit').click()
  await heard(page, 'submit')

  const result = await page.evaluate(async () => {
    window.sent = window.heard.findLast(m => m.type === 'submit')
    const { width, height, data } = await window.pixels(window.sent.png)
    const at = (x, y) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)]
    // A halo is a pixel lighter than both colors it sits between.
    let halo = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 2] > 70) halo++
    return { width, height, center: at(512, 512), corner: at(30, 30), halo, types: [window.sent.png.type, window.sent.psd.size > 1000] }
  })
  expect(result).toEqual({ width: 1024, height: 1024, center: [224, 38, 43, 255], corner: [255, 220, 46, 255], halo: 0, types: ['image/png', true] })

  // Add a hidden and a named layer, then reopen the saved file in a new editor.
  await tool(page, 'Layers').click()
  await editor(page).locator('#layers').getByTitle(/Add New Layer|New Layer/i).first().click()
  await page.screenshot({ path: info.outputPath('layers.png') })
  await page.mouse.click(box.cx, box.y + 4)
  await tool(page, 'Pen').click()
  await circle(page, box, .3, .3, .2)
  await page.evaluate(() => { window.heard.length = 0 })
  await tool(page, 'Submit').click()
  await heard(page, 'submit')
  await page.evaluate(() => { window.sent = window.heard.findLast(m => m.type === 'submit'); window.open(window.sent.psd) })
  await page.waitForFunction(() => window.heard.some(m => m.opened))
  await tool(page, 'Submit').click()
  await heard(page, 'submit')
  expect(await page.evaluate(async () => {
    const again = window.heard.findLast(m => m.type === 'submit')
    const [a, b] = await Promise.all([window.pixels(window.sent.png), window.pixels(again.png)])
    return a.data.every((value, i) => value === b.data[i])
  })).toBe(true)
  await tool(page, 'Layers').click()
  await expect(editor(page).locator('#layers').getByText('Drawing')).toBeVisible()
})

test('turning the device keeps the drawing and nothing scrolls', async ({ page }, info) => {
  await openEditor(page)
  let box = await canvas(page)
  await circle(page, box, 0, 0, .5)
  const save = async () => {
    await page.evaluate(() => { window.heard.length = 0 })
    await tool(page, 'Submit').click()
    await heard(page, 'submit')
    return page.evaluate(async () => (await window.pixels(window.heard.findLast(m => m.type === 'submit').png)).data.join())
  }
  const before = await save()
  const { width, height } = page.viewportSize()
  await page.setViewportSize({ width: height, height: width })
  await page.screenshot({ path: info.outputPath('turned.png') })
  for (const name of ['Pick', 'View', 'Purple', 'Submit']) {
    const button = await tool(page, name).boundingBox()
    expect(button.x + button.width).toBeLessThanOrEqual(height)
  }
  expect(await save() === before).toBe(true)
  box = await canvas(page)
  await circle(page, box, 0, 0, .3)
  await page.setViewportSize({ width, height })
  const after = await save()
  expect(after === before).toBe(false)
  expect(await page.frames().at(-1).evaluate(() => [scrollX, scrollY, document.documentElement.scrollHeight <= innerHeight, document.documentElement.scrollWidth <= innerWidth])).toEqual([0, 0, true, true])
})

test('undo, redo, eraser, eyedropper and clear', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  const center = async () => {
    await page.evaluate(() => { window.heard.length = 0 })
    await tool(page, 'Submit').click()
    await heard(page, 'submit')
    return page.evaluate(async () => {
      const { width, data } = await window.pixels(window.heard.findLast(m => m.type === 'submit').png)
      return [...data.slice((512 * width + 512) * 4, (512 * width + 512) * 4 + 3)]
    })
  }
  await expect(tool(page, 'Undo')).toBeDisabled()
  await tool(page, 'Fill').click()
  await tool(page, 'Blue').click()
  await page.mouse.click(box.cx, box.cy)
  expect(await center()).toEqual([33, 88, 214])
  await tool(page, 'Undo').click()
  expect(await center()).toEqual([255, 255, 255])
  await tool(page, 'Redo').click()
  expect(await center()).toEqual([33, 88, 214])
  await tool(page, 'Black').click()
  await tool(page, 'Pick').click()
  await page.mouse.click(box.cx, box.cy)
  await expect(tool(page, 'Blue')).toHaveAttribute('aria-pressed', 'true')
  await expect(tool(page, 'Fill')).toHaveAttribute('aria-pressed', 'true')
  await tool(page, 'Eraser').click()
  await page.mouse.move(box.cx - 20, box.cy); await page.mouse.down(); await page.mouse.move(box.cx + 20, box.cy, { steps: 8 }); await page.mouse.up()
  expect(await center()).toEqual([255, 255, 255])
  await tool(page, 'Undo').click()
  page.once('dialog', dialog => dialog.dismiss())
  await tool(page, 'View').click()
  await tool(page, 'Clear drawing').click()
  expect(await center()).toEqual([33, 88, 214])
  page.once('dialog', dialog => dialog.accept())
  await tool(page, 'View').click()
  await tool(page, 'Clear drawing').click()
  expect(await center()).toEqual([255, 255, 255])
  await tool(page, 'Undo').click()
  expect(await center()).toEqual([33, 88, 214])
})

test('the editor only opens a drawing for the page that holds it', async ({ page }) => {
  await page.evaluate(() => {
    const frame = document.createElement('iframe'); frame.src = '/portrait-editor/index.html'; document.body.append(frame)
  })
  await heard(page, 'ready')
  const frame = page.frames().at(-1)
  // Right shape and origin, wrong sender.
  await frame.evaluate(() => window.postMessage({ source: 'eights', type: 'open', name: 'Impostor' }, location.origin))
  // Right sender, unknown message.
  await page.evaluate(() => window.frames[0].postMessage({ source: 'other', type: 'open', name: 'Impostor' }, location.origin))
  await frame.evaluate(() => new Promise(resolve => setTimeout(resolve)))
  await expect(editor(page).getByText('Opening the editor...')).toBeVisible()
  expect(await page.evaluate(() => window.heard.map(m => m.type))).toEqual(['ready'])
  // A file that is not a drawing reports an error and can still be canceled.
  await page.evaluate(() => window.frames[0].postMessage({ source: 'eights', type: 'open', name: 'X', psd: new Blob(['nope']) }, location.origin))
  await heard(page, 'error')
  await tool(page, 'Cancel').click()
  await heard(page, 'cancel')
})

test('the editor build names its source and carries its notices', async ({ page }) => {
  const notices = await page.evaluate(() => fetch('/portrait-editor/LICENSES.txt').then(r => r.text()))
  expect(notices).toContain('b86ba7d0edb2c48ad21ca58aae4775fccf329632')
  expect(notices).toContain('Copyright (c) 2026 bitbof')
  const html = readFileSync('public/portrait-editor/index.html', 'utf8')
  expect(html).toContain('<title>Eights Portrait Editor</title>')
  expect(html).not.toMatch(/kleki/i)
})

test('a tap works right after a quick touch stroke', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone')
  await openEditor(page)
  const box = await canvas(page)
  const cdp = await page.context().newCDPSession(page)
  const at = i => [{ x: box.cx + box.r * .6 * Math.cos(i / 24 * Math.PI), y: box.cy + box.r * .6 * Math.sin(i / 24 * Math.PI) }]
  for (const color of ['Red', 'Blue', 'Green']) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
    for (let i = 1; i < 20; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await tool(page, color).tap()
    await expect(tool(page, color)).toHaveAttribute('aria-pressed', 'true')
  }
  await expect(tool(page, 'Undo')).toBeEnabled()
})

test('a quick stroke ends where the pointer is lifted', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  await page.mouse.move(box.cx - box.r * .5, box.cy); await page.mouse.down()
  await page.mouse.move(box.cx + box.r * .5, box.cy); await page.mouse.up()
  await tool(page, 'Submit').click()
  await heard(page, 'submit')
  expect(await page.evaluate(async () => {
    const { data } = await window.pixels(window.heard.findLast(m => m.type === 'submit').png)
    return [270, 512, 700, 760, 790].map(x => data[(512 * 1024 + x) * 4] < 128)
  })).toEqual([true, true, true, true, false])
})

test('quick taps fill at once, in the color chosen', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone')
  await openEditor(page)
  const box = await canvas(page)
  const cdp = await page.context().newCDPSession(page)
  const tap = async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.cx, y: box.cy }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await circle(page, box, 0, 0, .6)
  await tool(page, 'Red').tap()
  await tool(page, 'Fill').tap()
  for (const [name, color] of [['Sky', [99, 200, 242]], ['Yellow', [255, 220, 46]]]) {
    await tap()
    await tool(page, name).tap()
    await tap()
    await page.evaluate(() => { window.heard.length = 0 })
    await tool(page, 'Submit').tap()
    await heard(page, 'submit')
    expect(await page.evaluate(async () => {
      const { data } = await window.pixels(window.heard.findLast(m => m.type === 'submit').png)
      return [...data.slice((512 * 1024 + 512) * 4, (512 * 1024 + 512) * 4 + 3)]
    })).toEqual(color)
  }
})

test('steady drawing is still copied, and Eights can ask for a copy at once', async ({ page }) => {
  test.setTimeout(60_000)
  await openEditor(page)
  const box = await canvas(page)
  const copies = () => page.evaluate(() => window.heard.filter(m => m.psd).map(m => Boolean(m.isRequested)))
  let strokes = 0
  // Never pause long enough for the usual copy.
  const started = Date.now()
  while (!(await copies()).length && Date.now() - started < 30_000) {
    const x = box.x + box.width * (.2 + strokes % 10 * .06), y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 20, y + 30, { steps: 8 })
    await page.mouse.up()
    strokes++
  }
  expect(await copies()).toEqual([false])
  await page.evaluate(() => window.frames[0].postMessage({ source: 'eights', type: 'copy' }, location.origin))
  await expect.poll(async () => (await copies()).at(-1)).toBe(true)
})
