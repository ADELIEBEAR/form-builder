const INCIDENT_BLOCKED_IPS = new Set(['194.36.25.113'])

export function isBlockedSource(headers, configured = '') {
  const blocked = new Set([...INCIDENT_BLOCKED_IPS, ...String(configured).split(/[\s,]+/).filter(Boolean)])
  const addresses = ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip']
    .map(key => String(headers.get(key) || '').split(',')[0].trim().replace(/^::ffff:/, ''))
  return addresses.some(address => address && blocked.has(address))
}

export function unsafeSpreadsheetValue(value) {
  return String(value ?? '').normalize('NFKC')
    .split(/[\r\n\u000b\u000c\u0085\u2028\u2029]/u)
    .some((line, index) => {
      const candidate = line.replace(/^[\s\p{Cc}\p{Cf}\u034f']+/u, '').trimEnd()
      const prefix = index === 0
        ? /^[=+@-]/.test(candidate)
        : /^[=+@]/.test(candidate) || /^-(?:[\d=+@]|[A-Za-z_]+\s*\()/.test(candidate)
      const literal = /^[+-]\d+(?:[.,]\d+)?%?$/.test(candidate)
        || /^\+8210\d{8}$/.test(candidate.replace(/[\s()-]/g, ''))
        || /^@[\p{L}\p{N}_.-]+$/u.test(candidate)
      return prefix && !literal
    })
}

export function submissionIssue(fields, answers) {
  for (const field of fields) {
    const value = answers[field.id]
    const values = Array.isArray(value) ? value : [value]
    const present = values.some(item => String(item ?? '').trim())
    if (field.required && !present) return '필수 항목을 입력해 주세요.'
    if (!present) continue
    if (values.some(unsafeSpreadsheetValue)) return '수식 형식의 답변은 제출할 수 없습니다.'

    const text = String(value ?? '').trim()
    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return '올바른 이메일을 입력해 주세요.'
    if (field.type === 'phone') {
      const digits = text.replace(/\D/g, '')
      if (digits.length < 9 || digits.length > 15) return '올바른 전화번호를 입력해 주세요.'
    }
    if (field.type === 'consent' && field.required && text !== '동의') return '필수 동의가 필요합니다.'
    if (['single', 'select', 'multi'].includes(field.type) && Array.isArray(field.options) && field.options.length) {
      const options = new Set(field.options.map(option => String(option?.label ?? option)))
      if (values.some(item => !options.has(String(item)))) return '올바른 보기를 선택해 주세요.'
    }
  }
  return ''
}
