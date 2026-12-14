import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
if (!process.env.QA_ORIGIN || !process.env.QA_OUTPUT) throw new Error('Set QA_ORIGIN and QA_OUTPUT.')
const origin = new URL(process.env.QA_ORIGIN).origin
const output = process.env.QA_OUTPUT
await fs.mkdir(output, { recursive: true })
const userId = '22222222-2222-4222-8222-222222222222'
const ids = ['11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333']
const now = new Date().toISOString()
const forms = ids.map((id, i) => ({
  id, user_id: userId, title: i ? 'Earlier campaign' : 'Active campaign',
  theme_c1: i ? '#f43f5e' : '#2463eb', theme_c2: i ? '#fb7185' : '#60a5fa',
  archived_at: null, is_published: true, slug: `qa-${i}`, questions: [], settings: {},
  created_at: now, updated_at: now, group_tag: i ? 'Previous' : 'Current',
}))
const responses = ids.map((form_id, i) => ({
  id: String(i + 1), form_id, answers: { Name: i ? 'Earlier applicant' : 'Active applicant', Phone: '01048267395' },
  submitted_at: `2026-11-12T03:00:0${2 - i}Z`,
}))
const originalResponses = structuredClone(responses)
const writes = [], errors = []
const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
page.setDefaultTimeout(15000)
page.on('pageerror', err => errors.push(err.message))

function matches(row, params) {
  return [...params].every(([key, value]) => {
    if (value.startsWith('eq.')) return String(row[key]) === value.slice(3)
    if (value === 'is.null') return row[key] == null
    if (value.startsWith('in.(')) return value.slice(4, -1).replaceAll('"', '').split(',').includes(row[key])
    return true
  })
}

// Only static application assets reach the site. All auth and database traffic is synthetic.
await context.route('**/*', async route => {
  const req = route.request(), url = new URL(req.url())
  if (url.hostname.endsWith('.supabase.co')) {
    if (url.pathname === '/rest/v1/forms') {
      const rows = forms.filter(row => matches(row, url.searchParams))
      if (req.method() === 'PATCH') {
        assert.equal(url.searchParams.get('user_id'), `eq.${userId}`)
        const patch = req.postDataJSON()
        assert.deepEqual(Object.keys(patch).sort(), ['archived_at', 'updated_at'])
        writes.push(patch)
        rows.forEach(row => Object.assign(row, patch))
      } else assert.equal(req.method(), 'GET')
      return route.fulfill({ json: req.headers().accept?.includes('vnd.pgrst.object') ? rows[0] : rows })
    }
    if (url.pathname === '/rest/v1/responses' || url.pathname === '/rest/v1/response_report') {
      assert.equal(req.method(), 'GET')
      return route.fulfill({ json: responses.filter(row => matches(row, url.searchParams)) })
    }
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: { id: userId, user_metadata: {} } })
    return route.fulfill({ json: [] })
  }
  if (url.origin === origin && req.method() === 'GET') return route.continue()
  return route.abort()
})
await page.addInitScript(({ userId }) => {
  const expires = Math.floor(Date.now() / 1000) + 3600
  const part = value => btoa(JSON.stringify(value)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_')
  const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: userId, exp: expires, aud: 'authenticated' })}.qa-signature`
  localStorage.setItem('sb-ncvjuwkfjcqktcwyphew-auth-token', JSON.stringify({
    access_token: token, refresh_token: 'qa-refresh', token_type: 'bearer', expires_at: expires, expires_in: 3600,
    user: { id: userId, aud: 'authenticated', role: 'authenticated', email: 'qa@example.test', user_metadata: {} },
  }))
  sessionStorage.setItem('admin_unlocked_version', '2026-08-03-admin-pin-keypad')
}, { userId })

try {
  await page.goto(`${origin}/dashboard`)
  const oldCard = () => page.locator(`[data-form-id="${ids[1]}"]`)
  await oldCard().getByRole('button', { name: '안 쓰는 폼으로 이동' }).click()
  await oldCard().waitFor({ state: 'detached' })
  await page.getByRole('tab', { name: /안 쓰는 폼/ }).click()
  await oldCard().waitFor()
  await page.screenshot({ path: path.join(output, 'deployed-archive-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 900 })
  await page.screenshot({ path: path.join(output, 'deployed-archive-mobile.png'), fullPage: true })
  await page.getByRole('button', { name: '중복 체크', exact: true }).click()
  await page.getByRole('heading', { name: '중복 신청자 없음' }).waitFor()
  await page.getByText('전체 1개 폼 · 1개 응답 분석', { exact: true }).waitFor()
  await page.goto(`${origin}/dashboard`)
  await page.getByRole('tab', { name: /안 쓰는 폼/ }).click()
  await oldCard().getByRole('button', { name: '사용 중으로 복원' }).click()
  await oldCard().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '중복 체크', exact: true }).click()
  await page.getByText('2회 신청', { exact: true }).waitFor()
  assert.deepEqual(responses, originalResponses)
  assert.equal(forms[1].archived_at, null)
  assert.equal(forms[1].slug, 'qa-1')
  assert.equal(forms[1].is_published, true)
  assert.equal(writes.length, 2)
  assert.deepEqual(errors, [])
  await fs.writeFile(path.join(output, 'production-smoke.json'), JSON.stringify({ origin, status: 'passed', writes: '2 fixture-only archive updates', productionDataWrites: 0, errors }, null, 2))
  console.log('PASS built application: archive, restore, duplicate exclusion, preserved responses, desktop/mobile; no production data writes')
} catch (err) {
  console.error(JSON.stringify({ url: page.url(), errors }))
  await page.screenshot({ path: path.join(output, 'production-failure.png'), fullPage: true }).catch(() => {})
  throw err
} finally {
  await context.close()
  await browser.close()
}
