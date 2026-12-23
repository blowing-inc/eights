import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import AxeBuilder from '@axe-core/playwright'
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
// The gallery buttons also name the current choice, such as "Background Meadow".
const named = name => ['Background', 'Frame'].includes(name) ? { name: new RegExp(`^${name} `) } : { name, exact: true }
const tool = (page, name) => editor(page).getByRole('button', named(name))

// Submits, then reads [r, g, b, a] at canvas positions from -1 to 1, as drawn by the helpers above.
async function submit(page) {
  await page.evaluate(() => { window.heard.length = 0 })
  await tool(page, 'Submit').click()
  await heard(page, 'submit')
  await page.evaluate(() => { window.sent = window.heard.findLast(m => m.type === 'submit') })
}
async function colors(page, ...points) {
  await submit(page)
  return page.evaluate(async points => {
    const { data } = await window.pixels(window.sent.png)
    return points.map(([x, y]) => { const i = (Math.round(512 + y * 511) * 1024 + Math.round(512 + x * 511)) * 4; return [...data.slice(i, i + 4)] })
  }, points)
}
const reopen = async (page, psd = 'sent') => {
  await page.evaluate(key => window.open(window[key].psd || window[key]), psd)
  await page.waitForFunction(() => window.heard.some(m => m.opened))
}
const layerRow = (page, name) => editor(page).locator('#layers .kl-layer').filter({ hasText: name })
const layersSettled = page => editor(page).locator('#layers .kl-layer').evaluateAll(rows =>
  Promise.allSettled(rows.flatMap(row => row.getAnimations().map(slide => slide.finished))))
// A dropped row slides back into place. Until it settles it can cover its neighbors, where
// it would take the next drag, and its position does not yet show the order.
async function dragLayer(page, name, dy) {
  const at = await layerRow(page, name).locator('.kl-layer__label').boundingBox()
  await page.mouse.move(at.x + 20, at.y + 8); await page.mouse.down()
  await page.mouse.move(at.x + 20, at.y + 8 + dy, { steps: 8 }); await page.mouse.up()
  await layersSettled(page)
}
// Opens Layers if needed and lists it from the top down.
async function layers(page) {
  if (await editor(page).locator('#layers').isHidden()) await tool(page, 'Layers').click()
  await layersSettled(page)
  const rows = await editor(page).locator('#layers .kl-layer').evaluateAll(all => all
    .map(row => [row.getBoundingClientRect().top, row.querySelector('.kl-layer__label').textContent]).sort((a, b) => a[0] - b[0]))
  await tool(page, 'Layers').click()
  return rows.map(([, name]) => name)
}
async function setVisible(page, name, isVisible) {
  await tool(page, 'Layers').click()
  await layerRow(page, name).getByRole('checkbox').setChecked(isVisible)
  await tool(page, 'Layers').click()
}
async function drag(page, box, points) {
  const at = ([x, y]) => [box.cx + box.r * x, box.cy + box.r * y]
  await page.mouse.move(...at(points[0])); await page.mouse.down()
  for (const point of points.slice(1)) await page.mouse.move(...at(point), { steps: 8 })
  await page.mouse.up()
}
const CLEAR = [0, 0, 0, 0], WHITE = [255, 255, 255, 255], RED = [224, 38, 43, 255], SKY = [180, 227, 247, 255]
const around = (x, y, r) => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r], [x - r, y - r + .02]]

async function pickBackground(page, name) {
  if (await editor(page).locator('#background').isHidden()) await tool(page, 'Background').click()
  await tool(page, name + ' background').click()
  await expect(tool(page, name + ' background')).toHaveAttribute('aria-pressed', 'true')
  await tool(page, 'Background').click()
}

async function pickFrame(page, name) {
  if (await editor(page).locator('#frame').isHidden()) await tool(page, 'Frame').click()
  await tool(page, name).click()
  await expect(tool(page, name)).toHaveAttribute('aria-pressed', 'true')
  await tool(page, 'Frame').click()
}

// A red disc left of the middle, on Drawing. The Meadow behind it has plain sky there.
async function redDisc(page, box) {
  await pickBackground(page, 'Meadow')
  await tool(page, 'Red').click()
  await circle(page, box, -.4, 0, .15)
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx - box.r * .4, box.cy)
}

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
  await tool(page, 'Layers').click()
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
  expect(await layers(page)).toEqual(['Layer 1', 'Drawing', 'Background · White'])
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

test('a new drawing keeps its background on a layer of its own', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  expect(await layers(page)).toEqual(['Drawing', 'Background · White'])
  await circle(page, box, 0, 0, .5)
  await tool(page, 'Red').click()
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx, box.cy)
  expect(await colors(page, [0, 0], [.9, .9])).toEqual([RED, WHITE])
  // Filling beside a line above the background leaves no pale or see-through edge.
  await setVisible(page, 'Background', false)
  expect(await colors(page, [0, 0], [.9, .9])).toEqual([RED, CLEAR])
  expect(await page.evaluate(async () => {
    const { data } = await window.pixels(window.sent.png)
    let halo = 0
    for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
      const i = (y * 1024 + x) * 4
      if (Math.hypot(x - 512, y - 512) < 250 && (data[i + 3] < 250 || data[i + 1] > 60)) halo++
    }
    return halo
  })).toBe(0)
  await setVisible(page, 'Background', true)

  // Erasing reveals the background instead of painting over it.
  await tool(page, 'Eraser').click()
  await drag(page, box, [[-.1, 0], [.1, 0]])
  expect(await colors(page, [0, 0])).toEqual([WHITE])
  await setVisible(page, 'Background', false)
  expect(await colors(page, [0, 0])).toEqual([CLEAR])
  await setVisible(page, 'Background', true)

  // Reopening twice adds nothing, and new strokes still go on the upper layer.
  await submit(page)
  for (let i = 0; i < 2; i++) {
    await reopen(page)
    expect(await layers(page)).toEqual(['Drawing', 'Background · White'])
    await submit(page)
  }
  await tool(page, 'Pen').click()
  await drag(page, box, [[-.9, -.8], [-.7, -.8]])
  await setVisible(page, 'Background', false)
  expect(await colors(page, [-.8, -.8], [0, 0], [0, .3], [.9, .9])).toEqual([[0, 0, 0, 255], CLEAR, RED, CLEAR])
  await page.screenshot({ path: info.outputPath('no-background.png') })

  // Clearing starts over with the same two layers, in one undo step.
  await setVisible(page, 'Background', true)
  page.once('dialog', dialog => dialog.accept())
  await tool(page, 'View').click()
  await tool(page, 'Clear drawing').click()
  expect(await layers(page)).toEqual(['Drawing', 'Background · White'])
  expect(await colors(page, [-.8, -.8], [0, .3])).toEqual([WHITE, WHITE])
  await circle(page, box, 0, 0, .5)
  await setVisible(page, 'Background', false)
  expect(await colors(page, [.5, 0], [0, 0])).toEqual([[0, 0, 0, 255], CLEAR])
  for (let i = 0; i < 3; i++) await tool(page, 'Undo').click()
  expect(await colors(page, [0, .3], [.9, .9])).toEqual([RED, WHITE])
})

test('a drawing saved with one layer opens and saves as it was', async ({ page }) => {
  const old = gunzipSync(readFileSync('browser/portrait-one-layer.psd.gz')).toString('base64')
  await page.evaluate(async data => { window.old = await (await fetch('data:image/vnd.adobe.photoshop;base64,' + data)).blob() }, old)
  for (const source of ['old', 'sent']) {
    await reopen(page, source)
    expect(await layers(page)).toEqual(['Drawing'])
    expect(await colors(page, [0, 0], [.9, .9])).toEqual([RED, WHITE])
  }
  await tool(page, 'Background').click()
  await expect(editor(page).getByText('This drawing was started before backgrounds had their own layer.')).toBeVisible()
  await expect(tool(page, 'Night background')).toBeHidden()
  const box = await canvas(page)
  await tool(page, 'Eraser').click()
  await drag(page, box, [[-.1, 0], [.1, 0]])
  expect(await colors(page, [0, 0])).toEqual([WHITE])
  // Moving works here too. What it leaves behind is white, as with the eraser.
  await tool(page, 'Select').click()
  await drag(page, box, around(0, 0, .3))
  await drag(page, box, [[.2, .2], [.2, -.45]])
  await tool(page, 'Apply').click()
  expect(await colors(page, [.2, .2], [.2, -.45])).toEqual([WHITE, RED])
  expect(await layers(page)).toEqual(['Drawing'])
})

test('select and move part of a drawing without touching the background', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  const here = [-.4, 0], there = [.4, 0]
  expect(await colors(page, here, there)).toEqual([RED, SKY])

  const stage = await editor(page).locator('#stage').boundingBox()
  await tool(page, 'Select').click()
  expect(await editor(page).locator('#stage').boundingBox()).toEqual(stage)
  await expect(tool(page, 'Select')).toHaveAttribute('aria-pressed', 'true')
  await expect(tool(page, 'Lasso')).toHaveAttribute('aria-pressed', 'true')
  await expect(editor(page).getByText('Draw around something on the “Drawing” layer.')).toBeVisible()
  await expect(tool(page, 'Red')).toBeHidden()
  await page.screenshot({ path: info.outputPath('select.png') })

  // Cancel puts it back. So does Undo, which must not reach the earlier fill.
  for (const name of ['Cancel move', 'Undo']) {
    await drag(page, box, around(-.4, 0, .25))
    await expect(tool(page, 'Apply')).toBeVisible()
    if (name === 'Cancel move') {
      await drag(page, box, [here, there])
      await page.screenshot({ path: info.outputPath('moving.png') })
    }
    await tool(page, name).click()
    await expect(tool(page, 'Lasso')).toBeVisible()
    expect(await colors(page, here, there)).toEqual([RED, SKY])
  }

  // A step back within the move, then forward again.
  await drag(page, box, around(-.4, 0, .25))
  await drag(page, box, [here, there])
  await expect(tool(page, 'Redo')).toBeDisabled()
  await page.waitForTimeout(400) // Klecks groups the steps of one drag
  await tool(page, 'Undo').click()
  await expect(tool(page, 'Apply')).toBeVisible()
  await tool(page, 'Redo').click()
  await tool(page, 'Apply').click()
  expect(await colors(page, here, there)).toEqual([SKY, RED])
  await tool(page, 'Undo').click()
  expect(await colors(page, here, there)).toEqual([RED, SKY])
  await tool(page, 'Redo').click()
  expect(await colors(page, here, there)).toEqual([SKY, RED])

  // Nothing stays selected, so the pen draws anywhere.
  await tool(page, 'Pen').click()
  await drag(page, box, [[-.1, .7], [.1, .7]])
  expect((await colors(page, [0, .7]))[0][1]).toBeLessThan(60)

  // The moved part is on the Drawing layer and survives a save.
  await setVisible(page, 'Background', false)
  expect(await colors(page, here, there)).toEqual([CLEAR, RED])
  await setVisible(page, 'Background', true)
  await submit(page)
  await reopen(page)
  expect(await colors(page, here, there)).toEqual([SKY, RED])
  expect(await layers(page)).toEqual(['Drawing', 'Background · Meadow'])
})

test('an unfinished move is applied by other tools and saved in every copy', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  const here = [-.4, 0], there = [.4, 0]
  const copy = async () => {
    await page.evaluate(() => { window.heard.length = 0; window.frames[0].postMessage({ source: 'eights', type: 'copy' }, location.origin) })
    await page.waitForFunction(() => window.heard.some(m => m.isRequested))
    await page.evaluate(() => { window.copied = window.heard.findLast(m => m.isRequested).psd })
  }

  // An empty area says so and selects nothing.
  await tool(page, 'Select').click()
  await tool(page, 'Box').click()
  await drag(page, box, [[.3, .3], [.8, .8]])
  await expect(editor(page).getByText('Nothing there on the “Drawing” layer. Use Layers to switch.')).toBeVisible()
  await expect(tool(page, 'Apply')).toBeHidden()

  // The local copy follows the move without ending it, and forgets a canceled one.
  await page.waitForTimeout(1500)
  await drag(page, box, [[-.65, -.25], [-.15, .25]])
  await page.evaluate(() => { window.heard.length = 0 })
  await drag(page, box, [here, there])
  await page.waitForFunction(() => window.heard.some(m => m.type === 'changed' && m.psd))
  await expect(tool(page, 'Apply')).toBeVisible()
  await page.evaluate(() => { window.moved = window.heard.findLast(m => m.psd).psd; window.heard.length = 0 })
  await tool(page, 'Cancel move').click()
  await page.waitForFunction(() => window.heard.some(m => m.type === 'changed' && m.psd))
  await page.evaluate(() => { window.canceled = window.heard.findLast(m => m.psd).psd })

  // Another tool ends the move. Submitting does too, and nothing counts as unsaved after it.
  await drag(page, box, [[-.65, -.25], [-.15, .25]])
  await drag(page, box, [here, there])
  await tool(page, 'Pen').click()
  await expect(tool(page, 'Apply')).toBeHidden()
  expect(await colors(page, here, there)).toEqual([SKY, RED])
  await tool(page, 'Select').click()
  await drag(page, box, [[.15, -.25], [.65, .25]])
  await drag(page, box, [there, here])
  expect(await colors(page, here, there)).toEqual([RED, SKY])
  await page.waitForTimeout(1500)
  expect(await page.evaluate(() => window.heard.map(m => m.type).slice(window.heard.findLastIndex(m => m.type === 'submit')))).toEqual(['submit'])

  // Adding or switching a layer ends it as well, on the layer it started on.
  await drag(page, box, [[-.65, -.25], [-.15, .25]])
  await drag(page, box, [here, there])
  await copy()
  await tool(page, 'Layers').click()
  await editor(page).locator('#layers').getByTitle(/New Layer/i).first().click()
  await expect(editor(page).getByText('Draw around something on the “Layer 1” layer.')).toBeVisible()
  await tool(page, 'Layers').click()
  await setVisible(page, 'Background', false)
  expect(await colors(page, here, there)).toEqual([CLEAR, RED])

  for (const [key, expected] of [['moved', [SKY, RED]], ['canceled', [RED, SKY]], ['copied', [SKY, RED]]]) {
    await reopen(page, key)
    expect(await colors(page, here, there), key).toEqual(expected)
  }
})

test('a whole layer moves with the keyboard', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop')
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  await tool(page, 'Select').focus()
  await page.keyboard.press('Enter')
  await tool(page, 'Whole layer').focus()
  await page.keyboard.press('Enter')
  await expect(tool(page, 'Apply')).toBeVisible()
  // 80 steps of 5 px move the disc from the left to the right.
  await page.keyboard.down('Shift')
  for (let i = 0; i < 80; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.up('Shift')
  await tool(page, 'Apply').focus()
  await page.keyboard.press('Enter')
  expect(await colors(page, [-.4, 0], [.4, 0])).toEqual([SKY, RED])
  await tool(page, 'Whole layer').click()
  await page.keyboard.press('Escape')
  await expect(tool(page, 'Whole layer')).toBeVisible()
})

test('fingers can select, move, resize and still pinch', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone')
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
  const at = ([x, y]) => [box.cx + box.r * x, box.cy + box.r * y]
  const swipe = async (...path) => {
    await touch('touchStart', path[0])
    for (let i = 1; i < path.length; i++) for (let step = 1; step <= 6; step++) {
      await touch('touchMove', path[i].map((v, axis) => path[i - 1][axis] + (v - path[i - 1][axis]) * step / 6))
    }
    await touch('touchEnd')
  }
  await tool(page, 'Select').tap()
  await swipe(...around(-.4, 0, .25).map(at))
  await expect(tool(page, 'Apply')).toBeVisible()
  await swipe(at([-.4, 0]), at([.3, .3]))
  await page.screenshot({ path: info.outputPath('touch-moving.png') })

  // A finger just outside the corner still catches it.
  const grip = await editor(page).locator('.kl-free-transform__grip.at-2').boundingBox()
  await swipe([grip.x + grip.width + 8, grip.y + grip.height + 8], [grip.x + 60, grip.y + 60])
  const larger = await editor(page).locator('.kl-free-transform__grip.at-2').boundingBox()
  expect(larger.x - grip.x).toBeGreaterThan(30)

  // Two fingers zoom and leave the move open.
  await touch('touchStart', [box.x + 60, box.y + 40], [box.x + 120, box.y + 40])
  for (let i = 1; i <= 6; i++) await touch('touchMove', [box.x + 60 - i * 6, box.y + 40], [box.x + 120 + i * 6, box.y + 40])
  await touch('touchEnd')
  await expect(tool(page, 'Apply')).toBeVisible()
  const zoomed = await editor(page).locator('.kl-free-transform__grip.at-2').boundingBox()
  expect(zoomed.x).not.toBeCloseTo(larger.x, 0)
  await tool(page, 'Apply').tap()
  expect(await colors(page, [-.4, 0], [.3, .3])).toEqual([SKY, RED])

  // The button on the canvas drops a selection too, even while moving around the canvas.
  await tool(page, 'View').tap()
  await tool(page, 'Fit to screen').tap()
  await tool(page, 'Box').tap()
  await swipe(at([0, 0]), at([.6, .6]))
  await tool(page, 'View').tap()
  await tool(page, 'Move around').tap()
  await editor(page).getByTitle('Deselect').tap()
  await tool(page, 'Select').tap()
  await expect(tool(page, 'Whole layer')).toBeVisible()
  expect(await colors(page, [-.4, 0], [.3, .3])).toEqual([SKY, RED])
})

test('the editor controls are labeled and large enough at every size', async ({ page }, info) => {
  await openEditor(page)
  const sizes = info.project.name === 'phone' ? [[320, 568], [390, 844], [844, 390], [568, 320]] : [[1280, 800], [768, 1024]]
  const box = await canvas(page)
  await redDisc(page, box)
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await tool(page, 'Background').click()
    await page.screenshot({ path: info.outputPath(`${width}-Background-open.png`) })
    const panel = await editor(page).locator('#background').boundingBox()
    expect(panel.x).toBeGreaterThanOrEqual(0)
    expect(panel.y).toBeGreaterThanOrEqual(0)
    for (const name of ['Pen', 'Frame', 'Select', 'Layers']) {
      await tool(page, name).click()
      if (name === 'Frame') {
        const frames = await editor(page).locator('#frame').boundingBox()
        expect(frames.x).toBeGreaterThanOrEqual(0)
        expect(frames.y).toBeGreaterThanOrEqual(0)
      }
      for (const isMoving of name === 'Select' ? [false, true] : [false]) {
        if (isMoving) await tool(page, 'Whole layer').click()
        await page.screenshot({ path: info.outputPath(`${width}-${name}-${isMoving ? 'moving' : 'idle'}.png`) })
        const { violations } = await new AxeBuilder({ page }).include(['iframe', 'body'])
          .exclude(['iframe', '.top-overlay']) // Klecks' zoom message, caught while it fades
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
        expect(violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([])
        const small = await editor(page).locator('#controls button:visible, #background button:visible, #frame button:visible, #layers button:visible').evaluateAll(all => all.filter(el => {
          const { width, height, right } = el.getBoundingClientRect()
          return width < 24 || height < 24 || right > innerWidth || el.scrollWidth > el.clientWidth + 1
        }).map(el => el.textContent || el.ariaLabel))
        expect(small, `${width} ${name}`).toEqual([])
        if (isMoving) await tool(page, 'Cancel move').click()
      }
    }
    await tool(page, 'Layers').click()
    await tool(page, 'Pen').click()
  }
})

test('backgrounds change behind the drawing and stay with it', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  const pick = name => pickBackground(page, name)
  const NIGHT = [39, 51, 107, 255]
  await pick('Sunburst')
  await circle(page, box, 0, 0, .5)
  await tool(page, 'Red').click()
  await tool(page, 'Fill').click()
  // The rays meet inside this circle. They must not stop the fill or tint its edge.
  await page.mouse.click(box.cx - box.r * .2, box.cy - box.r * .2)
  await submit(page)
  const wrongInside = () => page.evaluate(async () => {
    const { data } = await window.pixels(window.sent.png)
    let wrong = 0
    for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
      const i = (y * 1024 + x) * 4
      // Only red, black or a blend of the two belongs inside.
      if (Math.hypot(x - 512, y - 512) < 250 && (data[i + 1] > 45 || data[i + 2] > 50 || data[i + 3] < 255)) wrong++
    }
    return wrong
  })
  expect(await wrongInside()).toBe(0)
  await page.screenshot({ path: info.outputPath('sunburst.png') })

  await pick('Night')
  expect(await colors(page, [0, 0], [-.95, -.95])).toEqual([RED, NIGHT])
  expect(await wrongInside()).toBe(0)
  await tool(page, 'Undo').click()
  expect(await layers(page)).toEqual(['Drawing', 'Background · Sunburst'])
  expect((await colors(page, [-.95, -.95]))[0]).not.toEqual(NIGHT)
  await tool(page, 'Redo').click()
  expect(await layers(page)).toEqual(['Drawing', 'Background · Night'])

  // A hidden background comes back when one is chosen, even the same one.
  await setVisible(page, 'Background', false)
  expect(await colors(page, [-.95, -.95])).toEqual([CLEAR])
  await pick('Night')
  expect(await colors(page, [0, 0], [-.95, -.95])).toEqual([RED, NIGHT])

  // It is still known after reopening, and drawing continues above it.
  await reopen(page)
  await tool(page, 'Background').click()
  await expect(tool(page, 'Night background')).toHaveAttribute('aria-pressed', 'true')
  await tool(page, 'Background').click()
  await tool(page, 'Eraser').click()
  await drag(page, box, [[-.1, 0], [.1, 0]])
  expect(await colors(page, [0, 0], [0, .3])).toEqual([NIGHT, RED])

  // Clear removes the drawing and keeps the background. Undo brings the drawing back.
  page.once('dialog', dialog => dialog.accept())
  await tool(page, 'View').click()
  await tool(page, 'Clear drawing').click()
  expect(await layers(page)).toEqual(['Drawing', 'Background · Night'])
  expect(await colors(page, [0, .3], [-.95, -.95])).toEqual([NIGHT, NIGHT])
  await tool(page, 'Undo').click()
  expect(await colors(page, [0, .3])).toEqual([RED])

  // Clear leaves real transparency, with the lines intact.
  await pick('Clear')
  await expect(editor(page).getByText('Cards show their own color')).toBeHidden()
  expect(await colors(page, [0, .3], [-.95, -.95])).toEqual([RED, CLEAR])
  await reopen(page)
  expect(await layers(page)).toEqual(['Drawing', 'Background · Clear'])
  await pick('White')
  expect(await colors(page, [0, .3], [-.95, -.95])).toEqual([RED, WHITE])
})

test('the background layer cannot be drawn on, moved, merged or removed', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  const panel = editor(page).locator('#layers')
  const row = name => layerRow(page, name)
  await tool(page, 'Layers').click()
  await page.screenshot({ path: info.outputPath('locked.png') })
  await expect(row('Background')).toContainText('Locked')
  await row('Background').locator('.kl-layer__label').click()
  await row('Background').locator('.kl-layer__label').dblclick()
  await expect(row('Drawing')).toHaveClass(/kl-layer--selected/)
  await expect(row('Background')).not.toHaveClass(/kl-layer--selected/)
  await expect(panel.getByTitle(/Remove Layer/i)).toBeDisabled()
  await expect(panel.getByTitle(/Merge/i).first()).toBeDisabled()

  await dragLayer(page, 'Drawing', 60)
  await dragLayer(page, 'Background', -60)
  expect(await layers(page)).toEqual(['Drawing', 'Background · White'])
  await tool(page, 'Layers').click()
  await panel.getByTitle(/New Layer/i).first().click()
  await dragLayer(page, 'Layer 1', 90)
  expect(await layers(page)).toEqual(['Drawing', 'Layer 1', 'Background · White'])

  // Removing the lowest drawing layer selects the next one, never the background.
  await tool(page, 'Layers').click()
  await panel.getByTitle(/Remove Layer/i).click()
  await expect(row('Drawing')).toHaveClass(/kl-layer--selected/)
  await expect(panel.getByTitle(/Remove Layer/i)).toBeDisabled()
  await tool(page, 'Layers').click()
  await drag(page, box, [[-.2, 0], [.2, 0]])
  await tool(page, 'Undo').click()
  expect(await colors(page, [0, 0])).toEqual([WHITE])
  await tool(page, 'Redo').click()
  await setVisible(page, 'Background', false)
  expect(await colors(page, [0, 0], [0, .5])).toEqual([[0, 0, 0, 255], CLEAR])
  await setVisible(page, 'Background', true)

  // Eight layers with the background. A full drawing reopens with the top one active.
  await tool(page, 'Layers').click()
  const add = panel.getByTitle(/New Layer/i).first()
  for (let i = 0; i < 6; i++) await add.click()
  await expect(add).toBeDisabled()
  await tool(page, 'Layers').click()
  const full = await layers(page)
  expect(full).toHaveLength(8)
  await submit(page)
  await reopen(page)
  expect(await layers(page)).toEqual(full)
  await tool(page, 'Layers').click()
  await expect(panel.locator('.kl-layer--selected .kl-layer__label')).toHaveText(full[0])
})

test('moving over the edge of the canvas cuts the drawing only when applied', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  await tool(page, 'Select').click()
  await drag(page, box, around(-.4, 0, .25))
  // Over the edge and back again loses nothing while the move is open.
  await drag(page, box, [[-.4, 0], [-.4, -.95]])
  await drag(page, box, [[-.4, -.95], [-.4, 0]])
  await tool(page, 'Apply').click()
  expect(await colors(page, [-.4, -.1], [-.4, .1])).toEqual([RED, RED])

  await drag(page, box, around(-.4, 0, .25))
  await drag(page, box, [[-.4, 0], [-.4, -.95]])
  await tool(page, 'Apply').click()
  expect(await colors(page, [-.4, 0], [-.4, -.95])).toEqual([SKY, RED])

  // A selection drawn past the edge takes what is there. The part that was cut off is gone.
  await drag(page, box, [[-.65, -.7], [-.65, -1.1], [-.15, -1.1], [-.15, -.7], [-.63, -.7]])
  // The view scrolls while a selection is drawn at the edge of the screen.
  await tool(page, 'View').click()
  await tool(page, 'Fit to screen').click()
  await tool(page, 'View').click()
  await drag(page, box, [[-.4, -.88], [-.4, .07]])
  await tool(page, 'Apply').click()
  expect(await colors(page, [-.4, -.1], [-.4, .07], [-.4, -.95])).toEqual([SKY, RED, SKY])
  await tool(page, 'Undo').click()
  await tool(page, 'Undo').click()
  expect(await colors(page, [-.4, -.1], [-.4, .1], [-.4, -.95])).toEqual([RED, RED, SKY])
})

// How see-through the submitted picture is inside and outside the circle, leaving out its smooth edge.
const alphaOfCircle = page => page.evaluate(async () => {
  const { data } = await window.pixels(window.sent.png)
  const wrong = { inside: 0, outside: 0 }
  for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
    const distance = Math.hypot(x + .5 - 512, y + .5 - 512), alpha = data[(y * 1024 + x) * 4 + 3]
    if (distance < 508 && alpha !== 255) wrong.inside++
    if (distance > 512 && alpha !== 0) wrong.outside++
  }
  return wrong
})
// What the editor itself shows there, as [r, g, b, a].
const shown = (page, box, ...points) => editor(page).locator('#stage canvas').first().evaluate((canvas, points) => {
  const { width, height } = canvas.getBoundingClientRect(), context = canvas.getContext('2d')
  return points.map(([x, y]) => [...context.getImageData(Math.round(x * canvas.width / width), Math.round(y * canvas.height / height), 1, 1).data])
}, points.map(([x, y]) => [box.width / 2 + box.r * x, box.height / 2 + box.r * y]))
// Remembers the last submitted picture, then counts the pixels that differ from it.
const keepPlain = page => page.evaluate(async () => { window.plain = (await window.pixels(window.sent.png)).data })
const changedPixels = page => page.evaluate(async () => {
  const { data } = await window.pixels(window.sent.png)
  let changed = 0
  for (let i = 0; i < data.length; i += 4) if ([0, 1, 2, 3].some(c => data[i + c] !== window.plain[i + c])) changed++
  return changed
})
const CORNER = [-.88, -.88], RIM = [0, -.91] // under a circle's cut, and on every frame's band

test('frames go over the drawing, cut true corners and come off again', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  // Red in the corner, which a circle hides.
  await tool(page, 'Pen').click()
  await drag(page, box, [[-.9, -.88], [-.86, -.88]])
  const before = await colors(page, CORNER, [-.4, 0], RIM)
  const mark = before[0] // the pen rounds its color by one step
  expect(mark[0] - mark[1]).toBeGreaterThan(150)
  expect(before.slice(1)).toEqual([RED, SKY])
  await keepPlain(page)

  await pickFrame(page, 'Gold square frame')
  expect(await layers(page)).toEqual(['Frame · Gold square', 'Drawing', 'Background · Meadow'])
  const [corner, disc, rim] = await colors(page, CORNER, [-.4, 0], RIM)
  expect([disc, rim[3], corner[3]]).toEqual([RED, 255, 255])
  expect(rim).not.toEqual(SKY)
  // Square edges: opaque right into the corners.
  expect((await colors(page, [-1, -1], [1, 1], [-1, 1], [1, -1])).map(color => color[3])).toEqual([255, 255, 255, 255])

  for (const name of ['Gold', 'Comic', 'Marquee', 'Hazard']) {
    await pickFrame(page, name + ' circle frame')
    expect(await colors(page, CORNER, [-.4, 0])).toEqual([CLEAR, RED])
    expect(await alphaOfCircle(page), name).toEqual({ inside: 0, outside: 0 })
  }
  // The editor shows the same thing as the picture it makes.
  await tool(page, 'View').click()
  await tool(page, 'Fit to screen').click()
  await tool(page, 'View').click()
  await expect.poll(() => shown(page, box, CORNER, [-.4, 0])).toEqual([CLEAR, RED])
  await page.screenshot({ path: info.outputPath('circle.png') })

  // Each choice was one step.
  await tool(page, 'Undo').click()
  expect((await layers(page))[0]).toBe('Frame · Marquee circle')
  for (let i = 0; i < 4; i++) await tool(page, 'Undo').click()
  expect(await layers(page)).toEqual(['Drawing', 'Background · Meadow'])
  await submit(page)
  expect(await changedPixels(page)).toBe(0)
  for (let i = 0; i < 2; i++) await tool(page, 'Redo').click()
  expect((await layers(page))[0]).toBe('Frame · Gold circle')
  expect(await colors(page, CORNER, [-.4, 0])).toEqual([CLEAR, RED])

  // The corner is still in the saved file and comes back without the frame.
  for (let i = 0; i < 2; i++) {
    await reopen(page)
    expect(await layers(page)).toEqual(['Frame · Gold circle', 'Drawing', 'Background · Meadow'])
    expect(await colors(page, CORNER, [-.4, 0])).toEqual([CLEAR, RED])
  }
  await tool(page, 'Pen').click()
  await drag(page, box, [[.2, .5], [.4, .5]])
  expect((await colors(page, [.3, .5]))[0]).toEqual([0, 0, 0, 255])
  await tool(page, 'Undo').click()
  await tool(page, 'Frame').click()
  await expect(tool(page, 'Gold circle frame')).toHaveAttribute('aria-pressed', 'true')
  await tool(page, 'Frame').click()
  await pickFrame(page, 'No frame')
  await submit(page)
  expect(await changedPixels(page)).toBe(0)
  // Undo brings the frame back, and drawing still goes below it.
  await tool(page, 'Undo').click()
  expect((await layers(page))[0]).toBe('Frame · Gold circle')
  await tool(page, 'Pen').click()
  await drag(page, box, [[-.1, .6], [.1, .6]])
  await pickFrame(page, 'No frame')
  expect((await colors(page, [0, .6], CORNER))).toEqual([[0, 0, 0, 255], mark])
})

test('the frame stays on top, out of the way of every tool', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  const panel = editor(page).locator('#layers'), row = name => layerRow(page, name)
  await pickFrame(page, 'Comic circle frame')
  // A fill runs under the frame and into the corners.
  await tool(page, 'Red').click()
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx, box.cy)
  expect(await colors(page, [0, 0], CORNER)).toEqual([RED, CLEAR])
  await setVisible(page, 'Frame', false)
  expect(await colors(page, [0, 0], CORNER, RIM, [1, 1])).toEqual([RED, RED, RED, RED])
  await tool(page, 'Frame').click()
  await expect(tool(page, 'No frame')).toHaveAttribute('aria-pressed', 'true')
  await pickFrame(page, 'Comic circle frame')
  expect(await colors(page, CORNER)).toEqual([CLEAR])

  await tool(page, 'Layers').click()
  await expect(row('Frame')).toContainText('Locked')
  await row('Frame').locator('.kl-layer__label').click()
  await row('Frame').locator('.kl-layer__label').dblclick()
  await expect(row('Drawing')).toHaveClass(/kl-layer--selected/)
  await expect(panel.getByTitle(/Remove Layer/i)).toBeDisabled()
  await dragLayer(page, 'Drawing', -60)
  await dragLayer(page, 'Frame', 60)
  expect(await layers(page)).toEqual(['Frame · Comic circle', 'Drawing', 'Background · White'])

  // It uses one of the eight layers, so seven are left for the rest.
  const add = panel.getByTitle(/New Layer/i).first(), remove = panel.getByTitle(/Remove Layer/i)
  await tool(page, 'Layers').click()
  for (let i = 0; i < 5; i++) await add.click()
  await expect(add).toBeDisabled()
  await expect(panel.getByTitle(/Duplicate Layer/i)).toBeDisabled()
  await page.screenshot({ path: info.outputPath('full.png') })
  await tool(page, 'Layers').click()
  const framed = await layers(page)
  expect(framed).toHaveLength(8)
  // At the limit it can still be replaced, also after reopening.
  await pickFrame(page, 'Hazard circle frame')
  const full = ['Frame · Hazard circle', ...framed.slice(1)]
  expect(await layers(page)).toEqual(full)
  await submit(page)
  await reopen(page)
  expect(await layers(page)).toEqual(full)
  await pickFrame(page, 'Gold square frame')
  await pickFrame(page, 'Hazard circle frame')
  expect(await layers(page)).toEqual(full)
  // Removing a layer selects the next one below the frame.
  await tool(page, 'Layers').click()
  await expect(panel.locator('.kl-layer--selected .kl-layer__label')).toHaveText(full[1])
  await remove.click()
  await expect(panel.locator('.kl-layer--selected .kl-layer__label')).toHaveText(full[2])
  await add.click()
  await expect(add).toBeDisabled()
  await tool(page, 'Layers').click()
  expect((await layers(page))[0]).toBe('Frame · Hazard circle')

  // Clear starts the drawing over. The background and frame are choices, so they stay.
  page.once('dialog', dialog => dialog.accept())
  await tool(page, 'View').click()
  await tool(page, 'Clear drawing').click()
  expect(await layers(page)).toEqual(['Frame · Hazard circle', 'Drawing', 'Background · White'])
  expect(await colors(page, [0, 0], CORNER)).toEqual([WHITE, CLEAR])
  await tool(page, 'Pen').click()
  await drag(page, box, [[-.1, 0], [.1, 0]])
  expect((await colors(page, [0, 0]))[0]).not.toEqual(WHITE)
  for (let i = 0; i < 2; i++) await tool(page, 'Undo').click()
  expect(await layers(page)).toHaveLength(8)
  expect(await colors(page, [0, 0], CORNER)).toEqual([RED, CLEAR])
})

test('a full drawing says how to make room for a frame and changes nothing itself', async ({ page }, info) => {
  await openEditor(page)
  const box = await canvas(page)
  const panel = editor(page).locator('#layers'), frames = editor(page).locator('#frames button')
  const note = editor(page).getByText('All 8 layers are in use')
  await redDisc(page, box)
  await tool(page, 'Pen').click()
  await tool(page, 'Layers').click()
  for (let i = 0; i < 6; i++) await panel.getByTitle(/New Layer/i).first().click()
  await tool(page, 'Layers').click()
  await drag(page, box, [[-.1, .6], [.1, .6]]) // on the top layer
  const full = await layers(page)
  expect(full).toHaveLength(8)
  await submit(page)
  await keepPlain(page)

  for (const isReopened of [false, true]) {
    if (isReopened) await reopen(page)
    await tool(page, 'Frame').click()
    await expect(note).toBeVisible()
    await expect(note).toContainText('open Layers and merge or remove one')
    for (const choice of await frames.all()) await expect(choice).toBeDisabled()
    await frames.first().dispatchEvent('click')
    await page.screenshot({ path: info.outputPath('no-room.png') })
    const { violations } = await new AxeBuilder({ page }).include(['iframe', '#frame']).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(violations.map(v => v.id)).toEqual([])
    await tool(page, 'Frame').click()
    expect(await layers(page)).toEqual(full)
    await submit(page)
    expect(await changedPixels(page)).toBe(0)
  }

  // Merging makes room without losing anything.
  await tool(page, 'Layers').click()
  await panel.getByTitle(/Merge/i).first().click()
  await tool(page, 'Layers').click()
  await submit(page)
  expect(await changedPixels(page)).toBe(0)
  await tool(page, 'Frame').click()
  await expect(note).toBeHidden()
  await tool(page, 'Frame').click()
  await pickFrame(page, 'Gold circle frame')
  expect(await layers(page)).toHaveLength(8)
  await submit(page)

  // Reopened at the limit, the frame comes off, its place can be used, and Undo puts everything back.
  await reopen(page)
  const framed = await layers(page)
  expect(framed).toHaveLength(8)
  await pickFrame(page, 'No frame')
  await submit(page)
  expect(await changedPixels(page)).toBe(0)
  await tool(page, 'Layers').click()
  await panel.getByTitle(/New Layer/i).first().click()
  await tool(page, 'Layers').click()
  await tool(page, 'Frame').click()
  await expect(note).toBeVisible()
  await tool(page, 'Frame').click()
  for (let i = 0; i < 2; i++) await tool(page, 'Undo').click()
  expect(await layers(page)).toEqual(framed)
  await page.evaluate(() => frames[0].postMessage({ source: 'eights', type: 'copy' }, location.origin))
  await page.waitForFunction(() => window.heard.some(m => m.isRequested && m.psd))
  await page.evaluate(() => { window.copy = window.heard.findLast(m => m.isRequested) })
  await reopen(page, 'copy')
  expect(await layers(page)).toEqual(framed)
  await pickFrame(page, 'No frame')
  await submit(page)
  expect(await changedPixels(page)).toBe(0)
})

test('a recovery copy keeps the frame and everything under it', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  await redDisc(page, box)
  await pickFrame(page, 'Gold circle frame')
  // Half of a move into the hidden corner is still open when the copy is made.
  await tool(page, 'Select').click()
  await drag(page, box, around(-.4, 0, .25))
  await drag(page, box, [[-.4, 0], [-.85, -.85]])
  // Ask for a copy, as Eights does. A timed one can fall in the middle of the drag.
  await page.evaluate(() => frames[0].postMessage({ source: 'eights', type: 'copy' }, location.origin))
  await page.waitForFunction(() => window.heard.some(m => m.isRequested && m.psd))
  await page.evaluate(() => { window.copy = window.heard.findLast(m => m.isRequested) })
  await reopen(page, 'copy')
  expect(await layers(page)).toEqual(['Frame · Gold circle', 'Drawing', 'Background · Meadow'])
  expect(await colors(page, [-.4, 0], CORNER)).toEqual([SKY, CLEAR])
  await pickFrame(page, 'No frame')
  expect(await colors(page, [-.4, 0], CORNER)).toEqual([SKY, RED])
})

test('a drawing saved with one layer can have a frame and lose it again', async ({ page }) => {
  const old = gunzipSync(readFileSync('browser/portrait-one-layer.psd.gz')).toString('base64')
  await page.evaluate(async data => { window.old = await (await fetch('data:image/vnd.adobe.photoshop;base64,' + data)).blob() }, old)
  await reopen(page, 'old')
  const before = await colors(page, [0, 0], [.9, .9])
  await keepPlain(page)
  await pickFrame(page, 'Marquee circle frame')
  expect(await colors(page, [0, 0], [.9, .9])).toEqual([before[0], CLEAR])
  await reopen(page)
  expect(await layers(page)).toEqual(['Frame · Marquee circle', 'Drawing'])
  // What the eraser leaves is still white here, as it was.
  await tool(page, 'Eraser').click()
  const box = await canvas(page)
  await drag(page, box, [[-.1, 0], [.1, 0]])
  expect(await colors(page, [0, 0])).toEqual([WHITE])
  await tool(page, 'Undo').click()
  await pickFrame(page, 'No frame')
  expect(await layers(page)).toEqual(['Drawing'])
  await submit(page)
  expect(await changedPixels(page)).toBe(0)
})

async function selectLayer(page, name) {
  await tool(page, 'Layers').click()
  await layerRow(page, name).locator('.kl-layer__label').click()
  await expect(layerRow(page, name)).toHaveClass(/selected/)
  await tool(page, 'Layers').click()
}
async function addLayer(page) {
  await tool(page, 'Layers').click()
  await editor(page).locator('#layers').getByTitle(/New Layer/i).first().click()
  await tool(page, 'Layers').click()
}
// Keeps the pixels of one layer in window[key], with every other layer hidden.
async function keepAlone(page, name, key) {
  for (const other of await layers(page)) await setVisible(page, other, other === name)
  await submit(page)
  await page.evaluate(async key => { window[key] = (await window.pixels(window.sent.png)).data }, key)
}
const differences = (page, a, b) => page.evaluate(([a, b]) => {
  let count = 0
  for (let i = 0; i < window[a].length; i += 4) if ([0, 1, 2, 3].some(c => window[a][i + c] !== window[b][i + c])) count++
  return count
}, [a, b])

// Fill works as if the selected layer were the only one (#147).
for (const place of ['below', 'above']) test(`a stroke on a layer ${place} neither stops a fill nor leaves a fringe`, async ({ page }, info) => {
  test.setTimeout(120_000)
  await openEditor(page)
  const box = await canvas(page)
  const outline = () => circle(page, box, 0, 0, .6)
  const stroke = async () => {
    await tool(page, 'Green').click()
    await drag(page, box, [[-.85, -.8], [.85, .7]])
    await tool(page, 'Black').click()
  }
  await (place === 'below' ? stroke : outline)()
  await addLayer(page)
  await (place === 'below' ? outline : stroke)()
  const [filled, other] = place === 'below' ? ['Layer 1', 'Drawing'] : ['Drawing', 'Layer 1']
  await submit(page)
  await page.evaluate(() => { window.start = window.sent })
  await keepAlone(page, other, 'strokeBefore')

  const beside = [0, -.35], over = [0, -.05]
  let first = true
  for (const isVisible of [false, true]) for (const taps of [[beside], [over], [beside, over]]) {
    const name = `stroke ${isVisible ? 'visible' : 'hidden'}, taps at ${taps.join(' then ')}`
    await reopen(page, 'start')
    await setVisible(page, other, isVisible)
    await selectLayer(page, filled)
    await tool(page, 'Yellow').click()
    await tool(page, 'Fill').click()
    for (const [x, y] of taps) await page.mouse.click(box.cx + box.r * x, box.cy + box.r * y)
    if (isVisible && taps.length > 1) await page.screenshot({ path: info.outputPath('filled.png') })
    await keepAlone(page, filled, first ? 'expected' : 'actual')
    if (first) {
      // Everything inside the outline is filled, up to the middle of the line, and nothing outside it.
      expect(await page.evaluate(() => {
        let empty = 0, outside = 0
        for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
          const i = (y * 1024 + x) * 4, distance = Math.hypot(x - 512, y - 512)
          if (distance < 300 && window.expected[i + 3] < 255) empty++
          if (distance > 330 && window.expected[i + 3]) outside++
        }
        return { empty, outside }
      }), name).toEqual({ empty: 0, outside: 0 })
    } else expect(await differences(page, 'expected', 'actual'), name).toBe(0)
    first = false
    await keepAlone(page, other, 'strokeAfter')
    expect(await differences(page, 'strokeBefore', 'strokeAfter'), name).toBe(0)
  }
})

test('an empty layer under an outline on another layer fills completely', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  await addLayer(page)
  await circle(page, box, 0, 0, .6)
  await keepAlone(page, 'Layer 1', 'outlineBefore')
  for (const name of await layers(page)) await setVisible(page, name, true)
  await selectLayer(page, 'Drawing')
  await tool(page, 'Red').click()
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx, box.cy)
  expect(await colors(page, [0, 0], [.6, 0], [.9, .9])).toEqual([RED, [0, 0, 0, 255], RED])
  await keepAlone(page, 'Drawing', 'filled')
  expect(await page.evaluate(red => window.filled.every((value, i) => value === red[i % 4]), RED)).toBe(true)
  await keepAlone(page, 'Layer 1', 'outlineAfter')
  expect(await differences(page, 'outlineBefore', 'outlineAfter')).toBe(0)
})

test('recoloring a stroke on its own layer keeps its edges smooth', async ({ page }) => {
  await openEditor(page)
  const box = await canvas(page)
  await tool(page, 'Green').click()
  await drag(page, box, [[-.6, -.5], [.6, .4]])
  await keepAlone(page, 'Drawing', 'before')
  await tool(page, 'Red').click()
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx, box.cy - box.r * .05)
  await keepAlone(page, 'Drawing', 'after')
  const result = await page.evaluate(red => {
    let soft = 0, reshaped = 0, oldColor = 0
    for (let i = 0; i < window.before.length; i += 4) {
      const alpha = window.before[i + 3]
      if (alpha > 0 && alpha < 255) soft++
      // Nearly solid pixels may become solid, which nobody can see.
      if (Math.abs(window.after[i + 3] - alpha) > 8) reshaped++
      // How far the pixel is from red, as far as its transparency lets it show.
      if ([0, 1, 2].some(c => Math.abs(window.after[i + c] - red[c]) * window.after[i + 3] / 255 > 8)) oldColor++
    }
    return { isSmooth: soft > 500, reshaped, oldColor }
  }, RED)
  expect(result).toEqual({ isSmooth: true, reshaped: 0, oldColor: 0 })
})

const part = async (page, selector) => editor(page).locator(selector).evaluate(el => {
  const { left, top, right, bottom } = el.getBoundingClientRect()
  return { left, top, right, bottom, width: right - left, height: bottom - top }
})
const overlaps = (a, b) => a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5

test('Background and Frame are galleries that show the current choice', async ({ page }, info) => {
  await openEditor(page)
  const swatch = name => tool(page, name).locator('canvas').evaluate(el => el.toDataURL())
  // Apart from the tools, with the names in view at every size.
  await expect(editor(page).getByRole('toolbar').getByRole('button')).toHaveText(['Pen', 'Eraser', 'Fill', 'Pick', 'Undo', 'Redo', 'Select', 'Layers', 'View'])
  const group = editor(page).getByRole('group', { name: 'Background and frame' })
  await expect(group.getByRole('button')).toHaveCount(2)
  for (const name of ['Background', 'Frame']) {
    await expect(group.locator('b', { hasText: name })).toBeInViewport()
    await expect(tool(page, name)).toHaveAttribute('aria-expanded', 'false')
  }
  await expect(tool(page, 'Background')).toHaveAccessibleName('Background White')
  await expect(tool(page, 'Frame')).toHaveAccessibleName('Frame None')

  const plain = [await swatch('Background'), await swatch('Frame')]
  await pickBackground(page, 'Meadow')
  await pickFrame(page, 'Gold circle frame')
  await expect(tool(page, 'Background')).toHaveAccessibleName('Background Meadow')
  await expect(tool(page, 'Frame')).toHaveAccessibleName('Frame Gold circle')
  const chosen = [await swatch('Background'), await swatch('Frame')]
  expect(chosen[0]).not.toBe(plain[0])
  expect(chosen[1]).not.toBe(plain[1])
  await page.screenshot({ path: info.outputPath('chosen.png') })
  // They follow Undo and a reopened drawing too.
  for (let i = 0; i < 2; i++) await tool(page, 'Undo').click()
  expect([await swatch('Background'), await swatch('Frame')]).toEqual(plain)
  for (let i = 0; i < 2; i++) await tool(page, 'Redo').click()
  await submit(page)
  await reopen(page)
  expect([await swatch('Background'), await swatch('Frame')]).toEqual(chosen)

  // From the keyboard: open at the current choice, pick another, and Escape returns.
  await tool(page, 'Background').focus()
  await page.keyboard.press('Enter')
  await expect(tool(page, 'Meadow background')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(tool(page, 'Background')).toHaveAccessibleName('Background Night')
  await page.keyboard.press('Escape')
  await expect(editor(page).locator('#background')).toBeHidden()
  await expect(tool(page, 'Background')).toBeFocused()
})

test('Layers stays open while drawing, filling, moving and choosing, until it is closed', async ({ page }, info) => {
  await openEditor(page)
  const panel = editor(page).locator('#layers')
  const isOpen = async step => {
    await expect(panel, step).toBeVisible()
    await expect(tool(page, 'Layers'), step).toHaveAttribute('aria-expanded', 'true')
    expect(overlaps(await part(page, '#stage'), await part(page, '#layers')), step).toBe(false)
  }
  await tool(page, 'Layers').click()
  await isOpen('opened')
  await panel.getByTitle(/New Layer/i).first().click()
  const box = await canvas(page)
  await circle(page, box, -.4, 0, .2)
  await isOpen('brushing')
  await tool(page, 'Red').click()
  await isOpen('color')
  await tool(page, 'Fill').click()
  await page.mouse.click(box.cx - box.r * .4, box.cy)
  await isOpen('filling')
  expect(await colors(page, [-.4, 0], [.4, 0])).toEqual([RED, WHITE])
  await isOpen('submitting')
  await tool(page, 'Undo').click()
  await tool(page, 'Redo').click()
  await isOpen('undo and redo')

  // The layer in use is marked, and a switch in the open list decides what Select moves.
  await expect(layerRow(page, 'Layer 1').getByRole('button', { name: 'Layer 1' })).toHaveAttribute('aria-pressed', 'true')
  await layerRow(page, 'Drawing').locator('.kl-layer__label').click()
  await expect(layerRow(page, 'Drawing').getByRole('button', { name: 'Drawing' })).toHaveAttribute('aria-pressed', 'true')
  await tool(page, 'Select').click()
  await drag(page, box, around(-.4, 0, .3))
  await expect(editor(page).getByText('Nothing there on the “Drawing” layer.')).toBeVisible()
  await layerRow(page, 'Layer 1').locator('.kl-layer__label').click()
  await drag(page, box, around(-.4, 0, .3))
  await drag(page, box, [[-.4, 0], [.4, 0]])
  await page.screenshot({ path: info.outputPath('moving.png') })
  await tool(page, 'Apply').click()
  await isOpen('moving')
  expect(await colors(page, [-.4, 0], [.4, 0])).toEqual([WHITE, RED])

  // Galleries and View open over it for a moment and leave it as it was.
  await tool(page, 'Background').click()
  await tool(page, 'Meadow background').click()
  await tool(page, 'Frame').click()
  await expect(editor(page).locator('#background')).toBeHidden()
  await tool(page, 'Gold square frame').click()
  await tool(page, 'View').click()
  await expect(editor(page).locator('#frame')).toBeHidden()
  await tool(page, 'Pen').click()
  await drag(page, box, [[-.1, .6], [.1, .6]])
  await expect(editor(page).locator('#view')).toBeHidden()
  await isOpen('galleries')
  await expect(panel.locator('.kl-layer__label')).toHaveCount(4)
  await page.keyboard.press('Escape')
  await isOpen('Escape')
  expect(await colors(page, [-.4, 0], [.4, 0])).toEqual([SKY, RED])
  expect((await colors(page, [0, .6]))[0]).not.toEqual(SKY)

  // Only its own buttons close it.
  await tool(page, 'Close layers').click()
  await expect(panel).toBeHidden()
  await expect(tool(page, 'Layers')).toBeFocused()
  await expect(tool(page, 'Layers')).toHaveAttribute('aria-expanded', 'false')
  await expect(editor(page).locator('#frame')).toBeHidden()
  await tool(page, 'Background').click()
  await tool(page, 'Layers').click()
  await expect(editor(page).locator('#background')).toBeHidden()
  await isOpen('reopened')
  await tool(page, 'Layers').click()
  await expect(panel).toBeHidden()
})

test('the open Layers list works from the keyboard and keeps the focus', async ({ page }) => {
  await openEditor(page)
  await tool(page, 'Layers').click()
  await editor(page).locator('#layers').getByTitle(/New Layer/i).first().focus()
  await page.keyboard.press('Enter')
  await expect(layerRow(page, 'Layer 1')).toHaveClass(/selected/)
  const drawing = layerRow(page, 'Drawing').getByRole('button', { name: 'Drawing' })
  await drawing.focus()
  await page.keyboard.press('Enter')
  await expect(drawing).toHaveAttribute('aria-pressed', 'true')
  await expect(drawing).toBeFocused()
  const shown = layerRow(page, 'Drawing').getByRole('checkbox', { name: 'Show Drawing' })
  await shown.focus()
  await page.keyboard.press('Space')
  await expect(shown).not.toBeChecked()
  await expect(shown).toBeFocused()
})

test('Layers leaves a usable canvas and controls at every size', async ({ page }, info) => {
  test.setTimeout(90_000)
  await openEditor(page)
  const sizes = info.project.name === 'phone' ? [[320, 568], [390, 664], [390, 844], [844, 390], [568, 320]] : [[1280, 800], [768, 1024]]
  await tool(page, 'Layers').click()
  for (let i = 0; i < 6; i++) await editor(page).locator('#layers').getByTitle(/New Layer/i).first().click()
  for (const [width, height] of sizes) for (const colorScheme of ['light', 'dark']) {
    const name = `${width}x${height} ${colorScheme}`
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height })
    const [stage, dock, controls] = [await part(page, '#stage'), await part(page, '#layers'), await part(page, '#controls')]
    expect(Math.min(stage.width, stage.height), name).toBeGreaterThanOrEqual(200)
    expect([overlaps(stage, dock), overlaps(stage, controls), overlaps(dock, controls)], name).toEqual([false, false, false])
    expect(Math.max(dock.bottom, controls.bottom), name).toBeLessThanOrEqual(height)
    // The layer in use, its list and the next colors are in view.
    await expect(editor(page).locator('.kl-layer--selected .kl-layer__label')).toBeInViewport()
    await expect(tool(page, 'Black')).toBeInViewport()
    for (const tall of ['Pen', 'View', 'Background', 'Frame', 'Close layers']) await expect(tool(page, tall)).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath(`${name}.png`) })
    const { violations } = await new AxeBuilder({ page }).include(['iframe', 'body']).exclude(['iframe', '.top-overlay'])
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(violations.map(v => [v.id, v.nodes.map(n => n.target)]), name).toEqual([])
    const box = await canvas(page)
    await drag(page, box, [[-.2, 0], [.2, 0]])
    expect((await colors(page, [0, 0]))[0], name).toEqual([0, 0, 0, 255])
    await tool(page, 'Undo').click()
  }
})

test('opening Layers keeps the zoom a player has chosen', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone')
  await openEditor(page)
  await tool(page, 'View').click()
  await tool(page, 'Zoom in').click()
  await tool(page, 'View').click()
  await expect(editor(page).locator('#view')).toBeHidden()
  await page.waitForTimeout(500) // the zoom glides
  await tool(page, 'Layers').click()
  const box = await editor(page).locator('#stage').boundingBox()
  // A stroke across the whole view covers about two thirds of the zoomed drawing.
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 2, y); await page.mouse.down()
  await page.mouse.move(box.x + box.width - 2, y, { steps: 12 }); await page.mouse.up()
  const [left, start, end, right] = await colors(page, [-.85, 0], [-.55, 0], [.55, 0], [.85, 0])
  expect([left, start, end, right]).toEqual([WHITE, [0, 0, 0, 255], [0, 0, 0, 255], WHITE])
})

test('a finger scrolls the layer list, taps a layer and drags it by its grip', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone')
  await openEditor(page)
  await tool(page, 'Layers').tap()
  for (let i = 0; i < 6; i++) await editor(page).locator('#layers').getByTitle(/New Layer/i).first().tap()
  const selected = editor(page).locator('.kl-layer--selected .kl-layer__label')
  const scrolled = () => editor(page).locator('.kl-layer').first().evaluate(el => el.parentElement.parentElement.scrollTop)
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const swipe = async (x, y, dy) => {
    await touch('touchStart', { x, y })
    for (let i = 1; i <= 8; i++) await touch('touchMove', { x, y: y + dy * i / 8 })
    await touch('touchEnd')
  }
  await expect(selected).toHaveText('Layer 6')
  const row = await layerRow(page, 'Layer 5').locator('.kl-layer__label').boundingBox()
  await swipe(row.x + 40, row.y + 8, -70)
  await expect.poll(scrolled).toBeGreaterThan(30)
  await expect(selected).toHaveText('Layer 6') // scrolling picks nothing
  await layerRow(page, 'Layer 3').locator('.kl-layer__label').tap()
  await expect(selected).toHaveText('Layer 3')
  const grip = await layerRow(page, 'Layer 3').getByTitle('Drag to reorder').boundingBox()
  await swipe(grip.x + grip.width / 2, grip.y + grip.height / 2, -36)
  await expect(selected).toHaveText('Layer 3')
  const order = await layers(page)
  expect(order.indexOf('Layer 3')).toBeLessThan(order.indexOf('Layer 4'))
})
