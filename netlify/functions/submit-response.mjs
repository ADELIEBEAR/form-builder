import { isIP } from 'node:net'
import { randomBytes } from 'node:crypto'
import { responseIdFor } from '../../supabase/functions/form-maker-sheet-sync/response-proof.mjs'
import { containsProbe, incidentAutomation, trafficClass } from '../../supabase/functions/_shared/submission-guard.mjs'
import { responseIssue } from '../../src/lib/responseIntegrity.js'
import { inspectSpreadsheetCell } from '../../src/lib/spreadsheetSafety.js'
import { validateFormAnswers } from '../lib/submission-validation.mjs'
import { isBlockedClient, normalizedAddress } from '../lib/client-address.js'

function env(key) { return globalThis.Netlify?.env?.get(key) ?? process.env[key] }

export const config = {
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip', 'domain'], windowSize: 60, windowLimit: 10 },
}

// Our own request pages on other addresses post here too, so any origin may send (no cookies are involved).
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const INTERNAL_SIGNUP_FORMS = new Set(['db-3tc93', 'db-2r6zb', 'db-5r2xj'])
const INTERNAL_SIGNUP_FORM_IDS = new Set([
  '0c3aa6c6-b0d8-4625-aed4-dd9131913ec9',
  'ddca8aa5-5e64-448c-8279-795d0e450280',
  'bf11eb1f-41dd-40e8-bd76-c7e4eff0eff5',
])

export default async function submitResponse(request, context) {
  if (isBlockedClient(context.ip, env('FORM_BUILDER_BLOCKED_CLIENT_IPS')) ||
      (request.method === 'POST' && incidentAutomation(request.headers))) {
    return new Response('Forbidden', { status: 403, headers: { ...CORS, 'Cache-Control': 'no-store' } })
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  const headers = {
    'content-type': request.headers.get('content-type'),
    'x-nf-client-connection-ip': context.ip,
    'x-fb-traffic': trafficClass(request.headers),
  }
  const result = await handler({ httpMethod: request.method, headers, body: await request.text() }, context)
  return new Response(result.body, { status: result.statusCode, headers: { ...result.headers, ...CORS } })
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function getClientIp(headers = {}) {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [String(key).toLowerCase(), value])
  )

  const value = normalizedAddress(normalized['x-nf-client-connection-ip'])
  return isIP(value) ? value : null
}

async function notifyBackup(url, anonKey, proof) {
  // An ambiguous timeout is safe to retry: the sheet deduplicates by response ID.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(new URL('/functions/v1/form-maker-sheet-sync', url), {
        method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'backup-response', proof }),
        redirect: 'error', signal: AbortSignal.timeout(18000),
      })
      if (res.ok && (await res.json()).ok === true) return
      if (res.status === 404) return // The duplicate guard skipped this row.
    } catch { /* Keep the original successful database submission. */ }
  }
  console.error('Backup did not acknowledge the submission')
}

export async function handler(event, context) {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST만 지원합니다.' })
  if (Buffer.byteLength(event.body || '', 'utf8') > 65536) return json(413, { error: '응답이 너무 큽니다.' })
  if (!String(event.headers?.['content-type'] || '').toLowerCase().startsWith('application/json')) return json(415, { error: 'JSON만 지원합니다.' })

  let payload
  try { payload = JSON.parse(event.body || '{}') }
  catch { return json(400, { error: '요청 본문이 올바른 JSON이 아닙니다.' }) }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return json(400, { error: '요청 형식이 올바르지 않습니다.' })
  const formId = String(payload.formId || '')
  const answers = payload.answers
  if (!UUID_PATTERN.test(formId) || !answers || Array.isArray(answers) || typeof answers !== 'object') {
    return json(400, { error: '폼 응답 형식이 올바르지 않습니다.' })
  }
  if (INTERNAL_SIGNUP_FORM_IDS.has(formId.toLowerCase())) return json(403, { error: '이 폼은 공개 신청을 받지 않습니다.' })
  if (responseIssue(answers)) return json(400, { error: '정상 신청 내용만 제출할 수 있습니다.' })
  if (Object.values(answers).some(value => typeof value === 'string' && inspectSpreadsheetCell(value).unsafe)) {
    return json(400, { error: '답변에 수식 형식의 문자를 입력할 수 없습니다.' })
  }
  if (containsProbe(payload)) return json(403, { error: '요청을 처리할 수 없습니다.' })

  const supabaseUrl = env('SUPABASE_URL') || env('VITE_SUPABASE_URL')
  const supabaseAnonKey = env('SUPABASE_ANON_KEY') || env('VITE_SUPABASE_ANON_KEY')
  const submitToken = env('FORM_SUBMIT_TOKEN')
  if (!supabaseUrl || !supabaseAnonKey || !submitToken) {
    return json(500, { error: '응답 저장 환경이 설정되지 않았습니다.' })
  }

  const formResponse = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/forms?id=eq.${formId}&is_published=eq.true&select=id,slug,questions`, {
    headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${supabaseAnonKey}` },
  })
  if (!formResponse.ok) return json(503, { error: '폼을 확인하지 못했습니다.' })
  const forms = await formResponse.json()
  if (!forms[0]) return json(404, { error: '공개된 폼이 아닙니다.' })
  if (INTERNAL_SIGNUP_FORMS.has(forms[0].slug)) return json(403, { error: '이 폼은 공개 신청을 받지 않습니다.' })
  const invalid = validateFormAnswers(answers, forms[0])
  if (invalid) return json(400, { error: invalid })

  const proof = randomBytes(32).toString('hex')
  const response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/responses`, {
    method: 'POST',
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`,
      'Content-Type': 'application/json',
      'x-form-submit-token': submitToken,
      'x-fb-traffic': event.headers?.['x-fb-traffic'] === 'script' ? 'script' : 'form',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      id: await responseIdFor(proof),
      form_id: formId,
      answers,
      ip_address: getClientIp(event.headers),
    }),
  })

  if (response.status === 429) return json(429, { error: '잠시 후 다시 신청해 주세요.' })
  if (!response.ok) {
    console.error('Supabase response insert failed:', response.status)
    return json(502, { error: '응답을 저장하지 못했습니다.' })
  }

  if (context?.waitUntil) context.waitUntil(notifyBackup(supabaseUrl, supabaseAnonKey, proof))
  return json(201, { ok: true })
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(statusCode === 429 ? { 'Retry-After': '120' } : {}),
    },
    body: JSON.stringify(body),
  }
}
