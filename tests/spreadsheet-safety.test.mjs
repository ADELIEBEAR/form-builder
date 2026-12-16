import test from 'node:test'
import assert from 'node:assert/strict'
import { csvCell, inspectSpreadsheetCell } from '../src/lib/spreadsheetSafety.js'
import { handler } from '../netlify/functions/submit-response.mjs'

test('identifies spreadsheet formulas without rejecting ordinary answers', () => {
  for (const value of ['=42', '\t\u200b\uFF1D42', " '=42", '+1+2', '-1+2', '@SUM(1)', 'safe\n=1+1', 'safe\r\n@SUM(1,1)', 'safe\n=IMPORTXML("http://x/","//a")']) {
    assert.equal(inspectSpreadsheetCell(value).unsafe, true, JSON.stringify(value))
  }
  for (const value of ['홍길동', '성함 = 별칭', '010-4826-7395', '+82 10-4826-7395', '-12.5%', '@테스트_1', '안내\n- 선택 사항']) {
    assert.equal(inspectSpreadsheetCell(value).unsafe, false, value)
  }
})

test('CSV skips formula interpretation and preserves CSV quoting', () => {
  assert.equal(csvCell('=42'), '"[text] =42"')
  assert.equal(csvCell('\uFEFF\uFF1D42'), '"[text] \uFEFF\uFF1D42"')
  assert.equal(csvCell('"quoted",\nmore'), '"""quoted"",\nmore"')
  assert.equal(csvCell('+82 10-4826-7395'), `"'+82 10-4826-7395"`)
  assert.equal(csvCell('safe\n=1+1'), '"[text] safe\n=1+1"')
  assert.equal(csvCell('010-4826-7395'), '"010-4826-7395"')
  assert.equal(csvCell(null), '""')
})

test('the submit endpoint rejects a formula before making any upstream requests', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('must not call upstream'))
  const result = await handler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      formId: 'b17a0ae6-3ebc-4b43-a364-08d5e0f1d773',
      answers: { Name: '홍길동', Phone: '010-4826-7395', Materials: '\u200b\uFF1D42' },
    }),
  })
  assert.equal(result.statusCode, 400)
  assert.match(JSON.parse(result.body).error, /수식/)
  assert.equal(request.mock.callCount(), 0)
})

test('the submit endpoint rejects formulas hidden after line breaks', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('must not call upstream'))
  for (const value of ['safe\n=1+1', 'safe\r\n@SUM(1,1)', 'safe\n=IMPORTXML("http://x/","//a")']) {
    const result = await handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ formId: 'b17a0ae6-3ebc-4b43-a364-08d5e0f1d773', answers: { Name: value } }),
    })
    assert.equal(result.statusCode, 400)
  }
  assert.equal(request.mock.callCount(), 0)
})
