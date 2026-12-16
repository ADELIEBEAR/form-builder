// Only the submitting server sees the random receipt. The database stores
// its one-way commitment in the existing UUID column, never the receipt.
export async function responseIdFor(proof) {
  if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return null
  const input = new TextEncoder().encode('sheet/response/v1:' + proof)
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input)).slice(0, 16)
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const h = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20)].join('-')
}
