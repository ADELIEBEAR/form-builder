import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = new URL(process.env.QA_ORIGIN || 'https://formbulerd.netlify.app').origin
const output = process.env.QA_OUTPUT
if (!output) throw new Error('Set QA_OUTPUT to a task-owned directory.')
await fs.mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext()
context.setDefaultTimeout(15000)
const errors = [], submissions = [], navigation = []
let sourceForm

// Read the deployed assets/form, but never write a response or increment views.
await context.route('**/*', async route => {
  const request = route.request(), url = new URL(request.url())
  if (request.method() !== 'GET') {
    if (url.origin === origin && url.pathname === '/api/submit-response') {
      submissions.push(request.postDataJSON())
      return route.fulfill({ status: 201, json: { ok: true } })
    }
    return route.fulfill({ status: 200, json: {} })
  }
  if (url.hostname.endsWith('.supabase.co') && url.pathname === '/rest/v1/forms') {
    const response = await route.fetch()
    const data = await response.json()
    sourceForm = Array.isArray(data) ? data[0] : data
    assert.equal(url.searchParams.get('slug'), 'eq.form-baiyw')
    return route.fulfill({ response })
  }
  return route.continue()
})

try {
  for (const [label, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]]) {
    const page = await context.newPage()
    await page.setViewportSize({ width, height })
    page.on('pageerror', error => errors.push(error.message))
    page.on('framenavigated', frame => navigation.push(frame.url()))
    await page.goto(`${origin}/f/form-baiyw`)
    const frame = page.frameLocator('iframe')
    await frame.locator('.sbt').waitFor()
    await page.screenshot({ path: path.join(output, `${label}-start.png`), fullPage: true })
    assert.ok((await frame.locator('body').innerText()).includes(sourceForm.title))
    await frame.locator('.sbt').click()
    await frame.locator('#sl0.active:not(.en)').waitFor()
    await frame.locator('#sl0 .ci').first().click()
    await frame.locator('#sl0 .ci').nth(2).click()
    await frame.locator('#sl0 .nb').click()
    await frame.locator('#sl1.active:not(.en)').waitFor()
    await frame.locator('#sl1 input').fill('Routing browser fixture')
    await frame.locator('#sl1 .nb').click()
    await frame.locator('#sl2.active:not(.en)').waitFor()
    await frame.locator('#sl2 input').fill('01000000000')
    await frame.locator('#sb').click()
    assert.equal(submissions.length, label === 'desktop' ? 0 : 1)
    await frame.locator('#sl2 input').fill('01048267395')
    await frame.locator('#sb').click()
    await frame.locator('#done.active:not(.en)').waitFor({ state: 'visible' })
    await page.screenshot({ path: path.join(output, `${label}-done.png`), fullPage: true })
    assert.equal(page.url(), `${origin}/f/form-baiyw`)
    assert.equal(await page.locator('iframe').count(), 1)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    const payload = submissions.at(-1)
    assert.equal(payload.formId, sourceForm.id)
    assert.equal(payload.answers[sourceForm.questions[1].label], 'Routing browser fixture')
    assert.equal(payload.answers[sourceForm.questions[2].label].replace(/\D/g, ''), '01048267395')
    for (const index of [0, 2]) assert.ok(payload.answers[sourceForm.questions[0].label].includes(sourceForm.questions[0].options[index]))
    await page.close()
  }
  assert.equal(submissions.length, 2)
  assert.deepEqual(errors, [])
  assert.ok(navigation.every(url => !url.includes('form-6ex31')))
  // These invalid requests are handled before any database write.
  const get = await fetch(`${origin}/api/submit-response`)
  assert.equal(get.status, 405)
  const invalid = await fetch(`${origin}/api/submit-response`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  assert.equal(invalid.status, 400)
  const result = { passed: true, viewports: 2, mockedSubmissions: 2, realResponseWrites: 0, sourceUrlUnchanged: true, errors }
  await fs.writeFile(path.join(output, 'verification.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  await browser.close()
}
