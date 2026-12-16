import test from 'node:test'
import assert from 'node:assert/strict'
import { validateFormAnswers } from '../netlify/lib/submission-validation.mjs'
import submitResponse, { handler, getClientIp, config } from '../netlify/functions/submit-response.mjs'

const form = { questions: [{ id: 1, type: 'short', label: '성함', required: true }, { id: 2, type: 'phone', label: '연락처', required: true }] }
test('valid form fields work; empty, foreign fields, test payloads and invalid phones fail', () => {
  assert.equal(validateFormAnswers({ 성함: '별칭', 연락처: '010-5551-2345' }, form), '')
  for (const answers of [{}, { t: 'f' }, { bulk: '1' }, { 성함: '별칭' }, { 성함: '별칭', 연락처: '01000000000' }, { 성함: {}, 연락처: '01055512345' }, { 성함: '별칭', 연락처: '01055512345', id: 'forged' }]) {
    assert.ok(validateFormAnswers(answers, form))
  }
})
test('required legal agreement and choice membership are enforced', () => {
  const f = { questions: [{ type: 'single', label: '선택', required: true, options: ['A', 'B'] }, { type: 'legal', required: true }] }
  assert.equal(validateFormAnswers({ 선택: 'A', 동의: '동의' }, f), '')
  assert.ok(validateFormAnswers({ 선택: 'C', 동의: '동의' }, f))
  assert.ok(validateFormAnswers({ 선택: 'A', 동의: '미동의' }, f))
})
test('renderer metadata is accepted but arbitrary fields remain rejected', () => {
  const answers = { 성함: '별칭', 연락처: '01055512345', _ts: '2026. 10. 28.', _formTitle: '검증 폼' }
  assert.equal(validateFormAnswers(answers, form), '')
  assert.ok(validateFormAnswers({ ...answers, _ts: {} }, form))
  assert.ok(validateFormAnswers({ ...answers, unexpected: 'x' }, form))
})
test('conditional branches do not require skipped fields', () => {
  const f = { questions: [{ type: 'single', label: '선택', options: ['끝', '계속'], required: true, branches: [{ optionIdx: 0, targetIdx: 'done' }] }, { type: 'short', label: '뒤', required: true }] }
  assert.equal(validateFormAnswers({ 선택: '끝' }, f), '')
  assert.ok(validateFormAnswers({ 선택: '계속' }, f))
})
test('client IP headers cannot spoof the observed connection', () => {
  assert.equal(getClientIp({ 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1', 'client-ip': '127.0.0.1' }), null)
  assert.equal(config.rateLimit.windowLimit, 10)
  assert.ok(config.rateLimit.aggregateBy.includes('ip'))
})
test('invalid HTTP envelopes are rejected without writes', async () => {
  assert.equal((await handler({ httpMethod: 'GET' })).statusCode, 405)
  assert.equal((await handler({ httpMethod: 'POST', headers: {}, body: '{}' })).statusCode, 415)
  assert.equal((await handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json' }, body: 'null' })).statusCode, 400)
  assert.equal((await handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json' }, body: 'a'.repeat(65537) })).statusCode, 413)
})

test('the incident client is blocked before a submission is read', async () => {
  const response = await submitResponse(new Request('https://example.test/api/submit-response', {
    method: 'POST', body: '{}', headers: { 'content-type': 'application/json' },
  }), { ip: '194.36.25.113' })
  assert.equal(response.status, 403)
})

test('internal signup forms cannot be submitted through the public form endpoint', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('must not call upstream'))
  for (const formId of [
    '0c3aa6c6-b0d8-4625-aed4-dd9131913ec9',
    'ddca8aa5-5e64-448c-8279-795d0e450280',
    'bf11eb1f-41dd-40e8-bd76-c7e4eff0eff5',
  ]) {
    const result = await handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ formId, answers: { q0: 'test' } }),
    })
    assert.equal(result.statusCode, 403)
  }
  assert.equal(request.mock.callCount(), 0)
})
