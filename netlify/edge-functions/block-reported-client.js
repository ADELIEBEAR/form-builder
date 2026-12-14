import { isBlockedClient } from '../lib/client-address.js'

// The submission function checks the same blocklist on the direct connection.
// Proxying it through context.next() can replace the visitor IP with the relay IP.
export const config = {
  path: '/*',
  excludedPath: [
    '/api/submit-response',
    '/api/submit-response/',
    '/.netlify/functions/submit-response',
    '/.netlify/functions/submit-response/',
  ],
}

export default function blockReportedClient(_request, context) {
  const blocklist = globalThis.Netlify?.env?.get('FORM_BUILDER_BLOCKED_CLIENT_IPS')
  if (!isBlockedClient(context.ip, blocklist)) return context.next()
  return new Response('Forbidden', {
    status: 403,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
