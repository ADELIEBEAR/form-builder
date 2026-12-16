// Kept self-contained for the standalone form runtime.
export function inspectSpreadsheetCell(value) {
  const original = String(value ?? '')
  const lines = original.normalize('NFKC').split(/[\r\n\u000b\u000c\u0085\u2028\u2029]/u)
  const inspected = lines.map((line, index) => {
    const candidate = line.replace(/^[\s\p{Cc}\p{Cf}\u034f']+/u, '').trimEnd()
    const hasFormulaPrefix = index === 0
      ? /^[=+@-]/.test(candidate)
      : /^[=+@]/.test(candidate) || /^-(?:[\d=+@]|[A-Za-z_]+\s*\()/.test(candidate)
    const isLiteral = /^[+-]\d+(?:[.,]\d+)?%?$/.test(candidate)
      || /^\+8210\d{8}$/.test(candidate.replace(/[\s()-]/g, ''))
      || /^@[\p{L}\p{N}_.-]+$/u.test(candidate)
    return { hasFormulaPrefix, unsafe: hasFormulaPrefix && !isLiteral }
  })
  const hasFormulaPrefix = inspected.some(line => line.hasFormulaPrefix)
  const unsafe = inspected.some(line => line.unsafe)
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
