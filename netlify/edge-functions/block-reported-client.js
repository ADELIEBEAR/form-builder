export const config = { path: '/*' }

function normalizedAddress(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^::ffff:/, '')
}

export default function blockReportedClient(_request, context) {
  const visitor = normalizedAddress(context.ip)
  const denied = (globalThis.Netlify?.env?.get('FORM_BUILDER_BLOCKED_CLIENT_IPS') ?? '')
    .split(/[\s,]+/)
    .map(normalizedAddress)

  if (!visitor || !denied.includes(visitor)) return context.next()
  return new Response('Forbidden', {
    status: 403,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
