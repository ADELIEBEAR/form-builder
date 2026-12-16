import { reportedAddress } from '../../supabase/functions/_shared/submission-guard.mjs'

export function normalizedAddress(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^::ffff:/, '')
}

export function isBlockedClient(ip, blocklist) {
  const visitor = normalizedAddress(ip)
  return reportedAddress(visitor) || (!!visitor && (blocklist ?? '').split(/[\s,]+/).some(entry => normalizedAddress(entry) === visitor))
}
