import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

// Runs in Chromium. Use the layout viewport because mobile browsers can zoom
// out automatically when an oversized child widens the document.
export function layoutIssues() {
  const issues = new Set()
  const width = document.documentElement.clientWidth
  const over = document.documentElement.scrollWidth - width
  if (over > 1) issues.add('Page exceeds viewport by ' + over + 'px')
  // A native modal makes the rest of the document inert and intentionally covers it.
  const surface = Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body
  // After a win the other cards stand partly behind the front one on purpose. Each comes
  // forward from the names below the cards, which are checked like any control.
  const isBehind = el => Boolean(el.closest('[data-aside]'))
  const elements = [...surface.querySelectorAll('button,input,textarea,select,a[href],[role=button],h1,h2,h3,label,p')].filter(el => !isBehind(el))
  const boxes = []
  // Content scrolled out of a panel is not drawn, so it cannot collide with anything.
  const visible = (el, { left, right, top, bottom }) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (parent === document.body || !/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue
      const clip = parent.getBoundingClientRect()
      top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom)
    }
    return bottom > top && { left, right, top, bottom }
  }
  for (const el of elements) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const name = (el.placeholder || el.innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 40)
    if (r.left < -1 || r.right > width + 1) issues.add('Outside viewport · ' + name)
    const style = getComputedStyle(el)
    const field = el.matches('input,textarea,select')
    // Editable values may scroll. Allow deliberately shortened text.
    if (!field && style.textOverflow !== 'ellipsis' && style.webkitLineClamp === 'none' && el.clientWidth &&
        (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2)) {
      issues.add('Text exceeds box · ' + name)
    }
    if (el.matches('h1,h2,h3,label,p')) continue
    // iOS zooms the page when a smaller field takes focus.
    if (matchMedia('(pointer: coarse)').matches && el.matches('input:not([type=checkbox],[type=radio],[type=file],[type=range],[type=color]),textarea,select') &&
        parseFloat(style.fontSize) < 16) {
      issues.add('Field zooms on focus · ' + name)
    }
    if (matchMedia('(pointer: coarse)').matches && el.matches('button,select') &&
        (r.width < 31.5 || r.height < 35.5)) {
      issues.add('Small touch target ' + name)
    }
    const shown = visible(el, r)
    if (!shown) continue
    // Nothing is found at the very edge of the viewport.
    const front = document.elementFromPoint((shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2)
    if (front && !el.disabled && !el.contains(front)) issues.add('Covered control · ' + name)
    for (const b of boxes) {
      if (el.contains(b.el) || b.el.contains(el)) continue
      if (Math.min(shown.right, b.r.right) - Math.max(shown.left, b.r.left) > 2 &&
          Math.min(shown.bottom, b.r.bottom) - Math.max(shown.top, b.r.top) > 2) {
        issues.add('Overlapping controls · ' + b.name + ' / ' + name)
      }
    }
    boxes.push({ el, name, r: shown })
  }
  // A heading may spill into a sibling button without either control moving.
  const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!node.textContent.trim() || isBehind(parent)) continue
    // Long words may break anywhere. A short one that breaks was squeezed by its neighbor.
    if (parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      for (const { 0: word, index } of node.textContent.matchAll(/(?<!\S)[\p{L}\p{N}]{2,9}(?!\S)/gu)) {
        range.setStart(node, index)
        range.setEnd(node, index + word.length)
        if (new Set(Array.from(range.getClientRects(), r => Math.round(r.top))).size > 1) issues.add('Broken word · ' + word)
      }
    }
    if (parent.closest('button,input,textarea,select,a,[role=button],style,script') ||
        !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    range.selectNodeContents(node)
    // Clipped text is not drawn outside its box, or the box around it.
    const clip = [parent, parent.parentElement].find(el => getComputedStyle(el).overflow === 'hidden')?.getBoundingClientRect()
    for (const line of range.getClientRects()) {
      const r = visible(parent, clip ? { left: Math.max(line.left, clip.left), right: Math.min(line.right, clip.right),
        top: Math.max(line.top, clip.top), bottom: Math.min(line.bottom, clip.bottom) } : line)
      if (!r) continue
      for (const b of boxes) {
        if (Math.min(r.right, b.r.right) - Math.max(r.left, b.r.left) > 3 &&
            Math.min(r.bottom, b.r.bottom) - Math.max(r.top, b.r.top) > 3) {
          issues.add('Text under control · ' + node.textContent.trim().slice(0, 25) + ' / ' + b.name)
        }
      }
    }
  }
  return [...issues]
}

export async function inspect(page, phase, name, fields = []) {
  const info = test.info()
  const start = info.errors.length
  await page.evaluate(async () => {
    await document.fonts.ready
    window.scrollTo(0, 0)
    document.querySelectorAll('.portrait img').forEach(image => { image.loading = 'eager' })
  })
  await expect(page.locator('.portrait img:not([data-loaded=true])')).toHaveCount(0)
  if (process.env.EIGHTS_A11Y) {
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    const findings = violations.flatMap(rule => rule.nodes.map(node => ({
      rule: rule.id, target: node.target, reason: node.failureSummary, html: node.html,
    })))
    await info.attach(name, { contentType: 'application/json', body: JSON.stringify(findings, null, 2) })
    expect.soft(findings, name).toEqual([])
    return
  }
  const issues = await page.evaluate(layoutIssues)
  for (const field of fields) {
    const input = page.getByPlaceholder(field, { exact: true })
    if (await input.count() !== 1 || !await input.isVisible() || !await input.isEditable()) {
      issues.push('Missing or unavailable field · ' + field)
    }
  }
  const file = info.project.name + '-' + name
  const png = await page.screenshot({ fullPage: !(await page.locator('dialog[open]').count()), animations: 'disabled', caret: 'hide' })
  await writeFile('visual-gallery/' + file + '.png', png)
  expect.soft(png).toMatchSnapshot(name + '.png', { maxDiffPixels: 0 })
  const changed = info.errors.length > start
  const { viewport, colorScheme } = info.project.use
  await info.attach('capture', { contentType: 'application/json', body: JSON.stringify({
    file, name, phase, ...viewport, colorScheme, changed, issues,
  }) })
  expect.soft(issues, file).toEqual([])
}
