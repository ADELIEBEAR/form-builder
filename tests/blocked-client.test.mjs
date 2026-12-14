import test from 'node:test'
import assert from 'node:assert/strict'
import blockReportedClient, { config } from '../netlify/edge-functions/block-reported-client.js'
import submitResponse from '../netlify/functions/submit-response.mjs'

const submissionPaths = ['/api/submit-response', '/.netlify/functions/submit-response']

test('only submission routes go directly to the function, including trailing slashes', () => {
  assert.deepEqual(config.excludedPath.slice().sort(),
    submissionPaths.flatMap(path => [path, path + '/']).sort())
})

test('the submission function checks the same blocklist before handling a request', async t => {
  const original = globalThis.Netlify
  t.after(() => {
    if (original === undefined) delete globalThis.Netlify
    else globalThis.Netlify = original
  })
  globalThis.Netlify = { env: { get: key => key === 'FORM_BUILDER_BLOCKED_CLIENT_IPS'
    ? '192.0.2.19, 2001:db8::b' : undefined } }
  for (const path of submissionPaths) {
    const request = () => new Request('https://example.invalid' + path, {
      method: 'POST', headers: { 'x-nf-client-connection-ip': '192.0.2.20' },
    })
    for (const ip of ['::ffff:192.0.2.19', '2001:db8::B']) {
      const response = await submitResponse(request(), { ip })
      assert.equal(response.status, 403)
      assert.equal(response.headers.get('cache-control'), 'no-store')
    }
    assert.equal((await submitResponse(request(), { ip: '192.0.2.20' })).status, 415)
  }
})

test('the firewall uses the platform network address and does not cache denials', async () => {
  const original = globalThis.Netlify
  globalThis.Netlify = { env: { get: () => '192.0.2.19' } }
  try {
    assert.equal(config.path, '/*')
    const request = new Request('https://example.invalid/f/example', {
      headers: { 'x-forwarded-for': '192.0.2.19' },
    })
    const next = () => new Response('normal request')
    const blocked = await blockReportedClient(request, { ip: '::ffff:192.0.2.19', next })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.headers.get('cache-control'), 'no-store')

    const allowed = await blockReportedClient(request, { ip: '192.0.2.20', next })
    assert.equal(allowed.status, 200)
    assert.equal(await allowed.text(), 'normal request')
    assert.equal((await blockReportedClient(request, { next })).status, 200)
  } finally {
    if (original === undefined) delete globalThis.Netlify
    else globalThis.Netlify = original
  }
})
