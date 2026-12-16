// Neither the network address nor the user agent is a credential. Keep these
// incident indicators separate from the data and authorization checks.
const reported = '194.36.25.113'
const scanner = /^(?:sqlmap|nuclei|nikto|zgrab|masscan)(?:[\s/]|$)/i
const incidentClient = /^(?:Python-urllib\/3\.12|curl\/7\.88\.1)$/i
const callbackHost = /(?:^|[^\p{L}\p{N}-])(?:webhook\.site|dnslog\.cn|(?:oastify|burpcollaborator)\.com|interact\.sh|oast\.(?:pro|live|site|online|fun|me))(?:$|[^\p{L}\p{N}-])/iu
const marker = /^(?:보안\s*테스트|rate6702|(?:alpha|bravo)_[0-9a-f]{6}|unique_marker|pentest|test_user|string_not_object)$/i

export function reportedAddress(value) {
  return String(value || '').trim().toLowerCase().replace(/^::ffff:/, '') === reported
}

export function incidentAutomation(headers) {
  const agent = (headers.get('user-agent') || '').trim()
  return scanner.test(agent) || (incidentClient.test(agent) &&
    !headers.has('origin') && !headers.has('referer') && !headers.has('sec-fetch-mode'))
}

// Only explicit scripting clients share a burst budget. A missing UA, an
// embedded browser or an ordinary cross-origin request is not enough.
export function trafficClass(headers) {
  const ua = (headers.get('user-agent') || '').trim()
  return /^(?:curl|wget|httpie|python-(?:requests|urllib|httpx)|go-http-client|libwww-perl|aiohttp|powershell)(?:\/|\s|$)/i.test(ua)
    ? 'script' : 'form'
}

export function containsProbe(value) {
  // Iterate instead of recursing over untrusted nested answers.
  const pending = [value]
  while (pending.length) {
    const item = pending.pop()
    if (typeof item === 'string') {
      const text = item.normalize('NFKC').replace(/[\p{Cf}\u034f]/gu, '').trim()
      if (marker.test(text) || callbackHost.test(text)) return true
    } else if (item && typeof item === 'object') {
      for (const [key, entry] of Object.entries(item)) pending.push(key, entry)
    }
  }
  return false
}
