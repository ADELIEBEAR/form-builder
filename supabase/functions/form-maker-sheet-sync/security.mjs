export function safeBackupCell(value) {
  const text = String(value ?? '')
  const hasFormulaLine = text.normalize('NFKC')
    .split(/[\r\n\u000b\u000c\u0085\u2028\u2029]/u)
    .some(line => /^[\s\p{Cc}\p{Cf}\u034f]*(?:[=+@]|-(?:\d|[=+@]|[A-Za-z_]+\s*\())/u.test(line))
  return hasFormulaLine ? `'${text}` : text
}
