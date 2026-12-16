import test from 'node:test'
import assert from 'node:assert/strict'
import { safeBackupCell } from '../supabase/functions/form-maker-sheet-sync/security.mjs'

test('keeps ordinary backup sheet values unchanged', () => {
  for (const value of ['삼성전자 대응 자료', '010-1234-5678', '- 체크 항목', '첫 줄\n다음 줄']) {
    assert.equal(safeBackupCell(value), value)
  }
})

test('escapes formulas in answers and column labels', () => {
  for (const value of ['=IMPORTXML("https://example.com", "//x")', 'safe\n=1+1', '\r\n@SUM(1,1)', '＋1+1', '-SUM(1,1)']) {
    assert.equal(safeBackupCell(value), `'${value}`)
  }
})
