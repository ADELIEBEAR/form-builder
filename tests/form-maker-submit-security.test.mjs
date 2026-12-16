import test from 'node:test'
import assert from 'node:assert/strict'
import { isBlockedSource, submissionIssue, unsafeSpreadsheetValue } from '../supabase/functions/form-maker-submit/security.mjs'

test('the incident VPN exit is blocked using the gateway address', () => {
  assert.equal(isBlockedSource(new Headers({ 'cf-connecting-ip': '194.36.25.113' })), true)
  assert.equal(isBlockedSource(new Headers({ 'x-forwarded-for': '194.36.25.113, 10.0.0.1' })), true)
  assert.equal(isBlockedSource(new Headers({ 'cf-connecting-ip': '203.0.113.5' })), false)
  assert.equal(isBlockedSource(new Headers({ 'cf-connecting-ip': '203.0.113.5' }), '203.0.113.5'), true)
})

test('formula probes are rejected including embedded lines', () => {
  for (const value of ['=1+1', '=IMPORTXML("https://example.test/","//x")', 'safe\n=1+1', 'safe\r\n@SUM(1,1)']) {
    assert.equal(unsafeSpreadsheetValue(value), true, value)
  }
  for (const value of ['홍길동', '010-1234-5678', '안내\n- 선택 사항']) {
    assert.equal(unsafeSpreadsheetValue(value), false, value)
  }
})

test('required fields and field formats are validated before persistence', () => {
  const fields = [
    { id: 'name', type: 'short', required: true },
    { id: 'email', type: 'email', required: true },
    { id: 'choice', type: 'select', required: true, options: ['A', 'B'] },
  ]
  const valid = { name: '홍길동', email: 'person@example.com', choice: 'A' }
  assert.equal(submissionIssue(fields, valid), '')
  assert.ok(submissionIssue(fields, { ...valid, name: '' }))
  assert.ok(submissionIssue(fields, { ...valid, email: 'not-an-email' }))
  assert.ok(submissionIssue(fields, { ...valid, choice: 'C' }))
  assert.ok(submissionIssue(fields, { ...valid, name: 'safe\n=1+1' }))
})

test('consent, phone, and multi-select retain normal answers', () => {
  const fields = [
    { id: 'phone', type: 'phone', required: true },
    { id: 'consent', type: 'consent', required: true },
    { id: 'materials', type: 'multi', required: true, options: ['자료 A', '자료 B'] },
  ]
  const valid = { phone: '010-1234-5678', consent: '동의', materials: ['자료 A'] }
  assert.equal(submissionIssue(fields, valid), '')
  assert.ok(submissionIssue(fields, { ...valid, phone: '123' }))
  assert.ok(submissionIssue(fields, { ...valid, consent: '미동의' }))
  assert.ok(submissionIssue(fields, { ...valid, materials: [] }))
  assert.ok(submissionIssue(fields, { ...valid, materials: ['없는 자료'] }))
})
