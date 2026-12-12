import test from 'node:test'
import assert from 'node:assert/strict'
import blockReportedClient, { config } from '../netlify/edge-functions/block-reported-client.js'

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
