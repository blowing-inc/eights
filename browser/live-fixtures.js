import { test as base } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

export const api = createClient('http://supabase_kong_' + process.env.EIGHTS_STACK + ':8000', process.env.SUPABASE_ANON_KEY)
export async function ok(request) {
  const { data, error } = await request
  if (error || data?.error) throw new Error(error?.message || data.error)
  return data
}
export const button = (page, name) => page.getByRole('button', { name })
export const text = (page, name) => page.getByText(name, { exact: true }).first()
export async function capture(page, name) {
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' })
}

export const test = base.extend({
  table: async ({ browser, baseURL }, provide) => {
    const actors = new WeakMap()
    const pages = []
    async function seat({ username, guestName, phone, superHost } = {}) {
      let actor
      const storageState = { cookies: [], origins: [] }
      if (username || guestName) {
        const { token, id } = await ok(api.rpc('eights_guest_session'))
        if (username) await ok(api.rpc('eights_register', { p_token: token, p_username: username, p_pin: '12345' }))
        if (superHost) {
          const { token: admin } = await ok(api.functions.invoke('verify-admin-pin', { body: { pin: process.env.EIGHTS_TEST_ADMIN_PIN } }))
          await ok(api.functions.invoke('admin-action', { body: { token: admin, action: 'set-super-host', params: { userId: id, isSuperHost: true } } }))
        }
        actor = { id, token, name: username || guestName, isGuest: !username }
        storageState.origins.push({ origin: baseURL, localStorage: [{ name: 'eights_session_token', value: token }] })
      }
      const page = await browser.newPage({ baseURL, storageState, ...(phone && {
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
      }) })
      actors.set(page, actor)
      pages.push(page)
      page.setDefaultTimeout(12_000)
      return page
    }
    try {
      await provide({ seat, actor: page => actors.get(page) })
    } finally {
      for (const page of pages) {
        if (!page.isClosed() && test.info().errors.length) await capture(page, 'Last screen ' + pages.indexOf(page))
        await page.close()
      }
    }
  },
})
