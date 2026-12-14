// Kept self-contained for the standalone form runtime.
export function inspectSpreadsheetCell(value) {
  const original = String(value ?? '')
  const candidate = original.normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}\u034f']+/u, '').trimEnd()
  const hasFormulaPrefix = /^[=+@-]/.test(candidate)
  const isLiteral = /^[+-]\d+(?:[.,]\d+)?%?$/.test(candidate)
    || /^\+8210\d{8}$/.test(candidate.replace(/[\s()-]/g, ''))
    || /^@[\p{L}\p{N}_.-]+$/u.test(candidate)
  const unsafe = hasFormulaPrefix && !isLiteral
  return {
    unsafe,
    // A visible prefix stays inert even if an editor strips spreadsheet quote markers.
    safeText: unsafe ? `[text] ${original}` : original,
    quoteAsText: hasFormulaPrefix || /^[\t\r\n]/.test(original),
  }
}

export function csvCell(value) {
  const { unsafe, safeText, quoteAsText } = inspectSpreadsheetCell(value)
  const cell = !unsafe && quoteAsText ? `'${safeText}` : safeText
  return `"${cell.replace(/"/g, '""')}"`
}
