import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import submit from '../netlify/functions/submit-response.mjs'
import block from '../netlify/edge-functions/block-reported-client.js'
import { containsProbe, incidentAutomation, trafficClass } from '../supabase/functions/_shared/submission-guard.mjs'

const formId = 'a21bcf81-83d0-4c9d-966d-900b052afcd2'
const request = (userAgent, label = '일반 신청') => new Request('https://example.invalid/api/submit-response', {
  method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': userAgent, 'x-fb-traffic': 'form' },
  body: JSON.stringify({ formId, answers: { name: label } }),
})

test('retired writer has no body, network, or database access, even with a valid gateway session', () => {
  let invoke
  runInNewContext(readFileSync(new URL('../supabase/functions/sheet-sync/index.ts', import.meta.url), 'utf8'),
    { Deno: { serve: fn => { invoke = fn } }, Response })
  for (const method of ['GET', 'POST', 'OPTIONS', 'PUT']) {
    const response = invoke(new Request('https://example.invalid', { method }))
    assert.equal(response.status, 410)
    assert.equal(response.body, null)
  }
})

test('shared indicators reject rotated IPs before looking up a form', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  for (const ip of ['192.0.2.12', '203.0.113.7', '2001:db8::99']) {
    for (const agent of ['Python-urllib/3.12', 'curl/7.88.1', 'Nuclei/1']) {
      assert.equal((await submit(request(agent), { ip })).status, 403)
    }
    for (const marker of ['보안테스트', 'rAtE6702', 'https://web\u200bhook.site/example']) {
      assert.equal((await submit(request('Mozilla/5.0', marker), { ip })).status, 403)
    }
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('legitimate answer text, normal browser profiles and embedded forms retain their own budget', () => {
  assert.equal(containsProbe({name:'김유미',note:'보안 테스트 일정 문의', phone:'010-5551-2345'}), false)
  assert.equal(containsProbe({notes:['normal', ['https://example.webhook.site/']]}), true)
  for (const ua of ['', 'Mozilla/5.0', 'KAKAOTALK', 'Deno/2.1', 'node']) {
    const headers = new Headers({'user-agent':ua})
    assert.equal(incidentAutomation(headers), false)
    assert.equal(trafficClass(headers), 'form')
  }
  assert.equal(trafficClass(new Headers({'user-agent':'python-requests/2'})), 'script')
})

test('a rate limit is not reported as success and never enqueues a backup', async t => {
  const config = { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'test', FORM_SUBMIT_TOKEN: 'test' }
  const previous = globalThis.Netlify
  globalThis.Netlify = { env: { get: k => config[k] } }
  t.after(() => { if (previous === undefined) delete globalThis.Netlify; else globalThis.Netlify = previous })
  const calls = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.includes('forms?')) return Response.json([{questions:[{label:'name',type:'short',required:true}]}])
    assert.ok(url.endsWith('/responses'))
    assert.equal(opts.headers['x-fb-traffic'], 'script')
    return Response.json({code:'PT429'}, {status:429})
  })
  const res = await submit(request('curl/8.1'), {ip:'192.0.2.10',waitUntil:()=>assert.fail('no backup')})
  assert.equal(res.status,429)
  assert.equal(res.headers.get('Retry-After'),'120')
  assert.equal(calls.mock.callCount(),2)
})

test('reported address is denied at the page edge even if the optional blocklist is empty', async () => {
  const response = await block(new Request('https://example.invalid/f/example'),
    {ip:'::ffff:194.36.25.113', next:()=>assert.fail('unexpected page load')})
  assert.equal(response.status,403)
})
