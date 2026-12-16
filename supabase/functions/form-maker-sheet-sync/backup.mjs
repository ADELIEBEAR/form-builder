import { responseIdFor } from './response-proof.mjs'

const WRITER = 'https://script.google.com/macros/s/AKfycby-KqvP9P5agWpkwa_GgH9xKaVQHzwbRZ_JerZOQ-fyHa1SpzRk5jZNSWfMCeg_LctKWw/exec'
const PREVIOUS = 'https://script.google.com/macros/s/AKfycbwuAXvf42y4dN-rscrs1dGoWj7OCHgtlISqLY8hEYxviaBUDkfTOb-N6Q8VIiQbFXKlyQ/exec'

export async function writeBackup(admin, payload) {
  const { data: token, error } = await admin.rpc('sheet_writer_credential_v1')
  if (error || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw Error('Backup credential unavailable')
  const signal = AbortSignal.timeout(14000)
  // Do not forward the credential or answers to a redirect or a form-supplied URL.
  let res = await fetch(WRITER, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify([token, Date.now(), payload]), redirect: 'manual', signal,
  })
  if (res.status === 302 || res.status === 303) {
    const location = new URL(res.headers.get('location') || '', WRITER)
    if (location.origin !== 'https://script.googleusercontent.com') throw Error('Unexpected backup redirect')
    res = await fetch(location, { redirect: 'error', signal })
  }
  const receipt = res.ok ? await res.json().catch(() => null) : null
  if (receipt?.result !== 'success' || receipt.responseId !== payload._responseId) throw Error('Backup not acknowledged')
}

export async function backupResponse(admin, proof) {
  const id = await responseIdFor(proof)
  if (!id) return false
  const { data, error } = await admin.from('responses')
    .select('submitted_at,answers,form:forms!inner(title,settings->>scriptUrl)')
    .eq('id', id).gte('submitted_at', new Date(Date.now() - 180000).toISOString()).maybeSingle()
  if (error) throw Error('Backup lookup failed')
  // The duplicate guard can skip an insert without failing the submission.
  if (!data) return false
  const script = data.form?.scriptUrl?.trim()
  if (script && script !== WRITER && script !== PREVIOUS) return true
  const fields = Object.entries(data.answers || {}).filter(([k, v]) => !k.startsWith('_') && typeof v === 'string')
  if (!fields.length) return true
  const payload = Object.fromEntries(fields.map(([k, v]) => [k === '신청 ID' || k === '제출시간' ? '답변: ' + k : k, v]))
  payload._responseId = id
  payload._formTitle = data.form.title || '제목 없는 폼'
  payload._ts = new Date(data.submitted_at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })
  await writeBackup(admin, payload)
  return true
}
