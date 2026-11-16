import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { getForms, setFormArchived, duplicateForm, publishForm, unpublishForm, signOut, getResponsesForForms, optimizeExistingFormImages } from '../lib/supabase'
import { Archive, ArchiveRestore } from 'lucide-react'
import { formatBytes } from '../lib/imageAssets'
import { supabase } from '../lib/supabase'
import { createAndConnectSheet } from '../lib/googleSheets'
import s from './Dashboard.module.css'
import { useTheme } from '../lib/themeContext'
import { orderAnswerKeys } from '../lib/answerOrder'
import { normalizePhone } from '../lib/phoneValidation'

const RESULTS_PATH = '/responses'
const MIN_LOCAL_PHONE_SEARCH_DIGITS = 4
const MIN_FULL_PHONE_SEARCH_DIGITS = 7
const MAX_PHONE_SEARCH_RESULTS = 50
const MAX_ALL_RESPONSE_PREVIEW = 100
const ADMIN_UNLOCK_VERSION = '2026-08-03-admin-pin-keypad'
const ADMIN_UNLOCK_STORAGE_KEY = 'admin_unlocked_version'
const PIN_KEYS = ['1','2','3','4','5','6','7','8','9','clear','0','back']

function looksLikePhone(v) { return /^010\d{8}$/.test(normalizePhone(v)) }
function canSearchPhoneQuery(query) {
  if (query.length < MIN_LOCAL_PHONE_SEARCH_DIGITS) return false
  if (query === '010') return false
  if (query.startsWith('010') && query.length < MIN_FULL_PHONE_SEARCH_DIGITS) return false
  return true
}
function matchesPhoneQuery(phone, query) {
  if (!query) return false
  if (query.startsWith('010')) return phone.includes(query)
  return phone.slice(3).startsWith(query) || phone.includes(query)
}
function formatPhone(v) {
  const n = normalizePhone(v)
  if (n.length === 10) return n.slice(0,3)+'-'+n.slice(3,6)+'-'+n.slice(6)
  if (n.length === 11) return n.slice(0,3)+'-'+n.slice(3,7)+'-'+n.slice(7)
  return v
}
function formatVal(v) {
  const s = String(v||'')
  return looksLikePhone(s) ? formatPhone(s) : s
}
function formatAnswerValue(value) {
  if (Array.isArray(value)) return value.map(formatAnswerValue).filter(Boolean).join(', ')
  if (value && typeof value === 'object') return Object.values(value).map(formatAnswerValue).filter(Boolean).join(', ')
  return formatVal(String(value ?? ''))
}
function normalizeAnswerLabel(key, form) {
  if (!/^q\d+$/i.test(key)) return key
  const idx = Number(key.slice(1))
  const question = form?.questions?.[idx] || form?.questions?.[idx - 1]
  const label = question?.label?.trim()
  if (label) return label
  if (question?.type === 'multiple') return '선택 항목'
  if (question?.type === 'phone') return '연락처'
  return key
}
function answerPriority(label) {
  const text = String(label || '').toLowerCase()
  if (/성함|성명|이름|별칭|name/.test(text)) return 0
  if (/전화|연락처|휴대폰|입장링크/.test(text)) return 1
  if (/필요|받고|링크|자료|선택|정보|보고싶/.test(text)) return 2
  if (/개인정보|동의/.test(text)) return 9
  return 5
}
function csvCell(value) {
  const s = value == null ? '' : String(value)
  return `"${s.replace(/"/g, '""')}"`
}
function downloadCsv(filename, rows) {
  const csv = '\ufeff' + rows.map(row => row.map(csvCell).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
function dateStartIso(value) {
  if (!value) return null
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString()
}
function dateEndIso(value) {
  if (!value) return null
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0).toISOString()
}
function safeFilePart(value) {
  return String(value || 'all').replace(/[^0-9a-zA-Z가-힣_-]/g, '-')
}

function extractPhonesFromAnswers(answers) {
  const phones = new Set()
  Object.values(answers || {}).forEach(v => {
    if (looksLikePhone(v)) phones.add(normalizePhone(v))
  })
  return [...phones]
}

function buildDedupedResponses(responses) {
  const seenPhones = new Set()
  return (responses || []).filter(r => {
    const phones = extractPhonesFromAnswers(r.answers)
    if (!phones.length) return true
    if (phones.some(phone => seenPhones.has(phone))) return false
    phones.forEach(phone => seenPhones.add(phone))
    return true
  })
}

function buildDuplicateAnalysis(responses, forms) {
  const formMap = new Map(forms.map(f => [f.id, f]))
  const phoneMap = new Map()
  const phoneFormMap = new Map()
  const infoByResponse = new Map()
  let noPhoneCount = 0
  const perFormRaw = new Map(forms.map(f => [f.id, {
    phoneSet: new Set(), noPhoneCount: 0,
    duplicateResponses: 0, duplicatePhones: new Set(),
    sameFormDuplicateResponses: 0, sameFormDuplicatePhones: new Set(),
    crossFormDuplicateResponses: 0, crossFormDuplicatePhones: new Set(),
  }]))

  ;(responses || []).forEach(r => {
    const phones = extractPhonesFromAnswers(r.answers)
    const form = formMap.get(r.form_id)
    const stats = perFormRaw.get(r.form_id)
    if (!phones.length) { noPhoneCount += 1; if (stats) stats.noPhoneCount += 1; return }
    phones.forEach(phone => {
      const entry = { id: r.id, formId: r.form_id, formTitle: form?.title || '제목 없음', group: form?.group_tag || '', submittedAt: r.submitted_at }
      if (!phoneMap.has(phone)) phoneMap.set(phone, [])
      phoneMap.get(phone).push(entry)
      const key = `${phone}::${r.form_id}`
      if (!phoneFormMap.has(key)) phoneFormMap.set(key, [])
      phoneFormMap.get(key).push(entry)
      if (stats) stats.phoneSet.add(phone)
    })
  })

  phoneMap.forEach(entries => entries.sort((a,b) => new Date(a.submittedAt) - new Date(b.submittedAt)))
  phoneFormMap.forEach(entries => entries.sort((a,b) => new Date(a.submittedAt) - new Date(b.submittedAt)))

  const groups = []
  let sameFormGroupCount = 0, sameFormDuplicateOnlyCount = 0, sameFormResponseCount = 0
  let crossFormGroupCount = 0, crossFormResponseCount = 0

  phoneMap.forEach((entries, phone) => {
    const formIds = [...new Set(entries.map(e => e.formId))]
    const sameFormGroups = formIds.map(formId => {
      const sameEntries = phoneFormMap.get(`${phone}::${formId}`) || []
      return { formId, formTitle: sameEntries[0]?.formTitle || formMap.get(formId)?.title || '제목 없음', count: sameEntries.length }
    }).filter(g => g.count > 1)
    const isSame = sameFormGroups.length > 0
    const isCross = formIds.length > 1
    if (!isSame && !isCross) return
    if (isSame) {
      sameFormGroupCount += sameFormGroups.length
      sameFormResponseCount += sameFormGroups.reduce((sum, g) => sum + g.count, 0)
      sameFormDuplicateOnlyCount += sameFormGroups.reduce((sum, g) => sum + g.count - 1, 0)
    }
    if (isCross) { crossFormGroupCount += 1; crossFormResponseCount += entries.length }

    let kind = '같은폼 중복'
    if (isSame && isCross) kind = '같은폼+다른폼 중복'
    else if (isCross) kind = '다른폼 중복'

    const forms = formIds.map(formId => ({ formId, title: formMap.get(formId)?.title || '제목 없음', count: entries.filter(e => e.formId === formId).length }))
    groups.push({
      phone, formattedPhone: formatPhone(phone), kind,
      count: entries.length, duplicateOnlyCount: Math.max(0, entries.length - 1), formCount: formIds.length,
      forms, sameFormGroups,
    })

    entries.forEach((entry, index) => {
      const sameEntries = phoneFormMap.get(`${phone}::${entry.formId}`) || []
      const sameIndex = sameEntries.findIndex(e => e.id === entry.id)
      const sameFormDuplicate = sameIndex > 0
      const crossFormDuplicate = isCross
      if (!sameFormDuplicate && !crossFormDuplicate) return
      let rowKind = ''
      if (sameFormDuplicate) rowKind += `같은폼 ${sameIndex + 1}번째 신청!`
      if (crossFormDuplicate) rowKind += rowKind ? ' / 다른폼 중복' : '다른폼 중복'
      infoByResponse.set(entry.id, {
        phone, formattedPhone: formatPhone(phone), duplicate: true, kind: rowKind,
        totalForPhone: entries.length, formCount: formIds.length, sameFormCount: sameEntries.length,
      })
      const stats = perFormRaw.get(entry.formId)
      if (stats) {
        stats.duplicateResponses += 1; stats.duplicatePhones.add(phone)
        if (sameFormDuplicate) { stats.sameFormDuplicateResponses += 1; stats.sameFormDuplicatePhones.add(phone) }
        if (crossFormDuplicate) { stats.crossFormDuplicateResponses += 1; stats.crossFormDuplicatePhones.add(phone) }
      }
    })
  })

  groups.sort((a,b) => b.duplicateOnlyCount - a.duplicateOnlyCount || b.count - a.count)
  const perFormStats = {}
  perFormRaw.forEach((stats, formId) => {
    perFormStats[formId] = {
      uniqueApplicants: stats.phoneSet.size + stats.noPhoneCount,
      duplicateResponses: stats.duplicateResponses,
      duplicatePhoneCount: stats.duplicatePhones.size,
      sameFormDuplicateResponses: stats.sameFormDuplicateResponses,
      sameFormDuplicatePhoneCount: stats.sameFormDuplicatePhones.size,
      crossFormDuplicateResponses: stats.crossFormDuplicateResponses,
      crossFormDuplicatePhoneCount: stats.crossFormDuplicatePhones.size,
    }
  })
  const uniqueApplicants = phoneMap.size + noPhoneCount
  return {
    summary: {
      totalResponses: (responses || []).length,
      uniqueApplicants,
      uniquePhoneCount: phoneMap.size,
      noPhoneCount,
      duplicateRemovalCount: Math.max(0, (responses || []).length - uniqueApplicants),
      duplicatePhoneCount: groups.length,
      duplicateGroupCount: groups.length,
      sameFormDuplicateGroupCount: sameFormGroupCount,
      sameFormDuplicateResponseCount: sameFormResponseCount,
      sameFormDuplicateOnlyCount,
      crossFormDuplicatePhoneCount: crossFormGroupCount,
      crossFormDuplicateResponseCount: crossFormResponseCount,
    }, groups, infoByResponse, perFormStats
  }
}


export default function Dashboard() {
  const { user } = useAuth()
  const { theme, toggle } = useTheme()
  const navigate = useNavigate()
  const [allForms, setForms] = useState([])
  const forms = useMemo(() => allForms.filter(form => !form.archived_at), [allForms])
  const archivedForms = useMemo(() => allForms.filter(form => form.archived_at), [allForms])
  const [formTab, setFormTab] = useState('active')
  const visibleForms = formTab === 'archived' ? archivedForms : forms
  const [archiving, setArchiving] = useState({})
  const archiveRequests = useRef(new Set())
  const formsRequest = useRef(0)
  const dataVersion = useRef(0)
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState(null)
  const [publishing, setPublishing] = useState({})
  const [duplicating, setDuplicating] = useState({})
  const [imageCleanup, setImageCleanup] = useState(null)
  const cleanupRunning = useRef(false)
  const [editingMemo, setEditingMemo] = useState(null)
  const [memoVal, setMemoVal] = useState('')
  const [editingTitle, setEditingTitle] = useState(null)
  const [titleVal, setTitleVal] = useState('')
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState(() => sessionStorage.getItem('groupFilter') || '전체')
  const [editingGroup, setEditingGroup] = useState(null)
  const [groupVal, setGroupVal] = useState('')
  const [targetFormId, setTargetFormId] = useState(null)
  const [pendingAction, setPendingAction] = useState(null)
  const memoRef = useRef(null)
  const titleRef = useRef(null)
  const groupRef = useRef(null)

  // ── 관리자 잠금
  const currentAdminPw = String(user?.user_metadata?.admin_pw || '0415').trim()
  const [isUnlocked, setIsUnlocked] = useState(() => sessionStorage.getItem(ADMIN_UNLOCK_STORAGE_KEY) === ADMIN_UNLOCK_VERSION)
  const [showPwModal, setShowPwModal] = useState(false)
  const [showSetPwModal, setShowSetPwModal] = useState(false)
  const [inputPw, setInputPw] = useState('')
  const [oldPw, setOldPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [pwError, setPwError] = useState('')

  // ── 응답 패널
  const [panelMode, setPanelMode] = useState(null)   // null | 'form' | 'all'
  const [panelForm, setPanelForm] = useState(null)   // 열린 폼 (form 모드)
  const [panelData, setPanelData] = useState(null)   // { responses, dupes, deduped }
  const [allRespData, setAllRespData] = useState(null) // 전체 응답
  const [allRespSearch, setAllRespSearch] = useState('')
  const [allRespLoading, setAllRespLoading] = useState(false)
  const allRespRequest = useRef(false)
  const [allRespScope, setAllRespScope] = useState('active')
  const [panelLoading, setPanelLoading] = useState(false)
  const [panelTab, setPanelTab] = useState('recent') // 'recent' | 'dupes' | 'deduped'

  // ── 전체 폼 통계 / 기간 CSV / Gemini 요약
  const [statsFrom, setStatsFrom] = useState('')
  const [statsTo, setStatsTo] = useState('')
  const [statsLoading, setStatsLoading] = useState(false)
  const [statsRows, setStatsRows] = useState(null)
  const [statsResponses, setStatsResponses] = useState([])
  const [statsDupes, setStatsDupes] = useState(null)
  const [statsAiLoading, setStatsAiLoading] = useState(false)
  const [statsAiText, setStatsAiText] = useState('')

  useEffect(() => {
    sessionStorage.removeItem('admin_unlocked')
    if (!user) { setLoading(false); return }

    loadForms(); saveGoogleToken()
    const onFocus = () => loadForms()
    window.addEventListener('focus', onFocus)
    return () => { formsRequest.current++; window.removeEventListener('focus', onFocus) }
  }, [user])

  // Discard cached analytics when a form enters or leaves the active set.
  useEffect(() => {
    dataVersion.current++
    allRespRequest.current = false
    setAllRespData(null)
    setAllRespLoading(false)
    resetStatsData()
    setStatsLoading(false)
    setStatsAiLoading(false)
  }, [forms.map(form => form.id).sort().join(',')])

  // Applications this browser has not opened yet, per form. Checked every 5 seconds; only counts are read here.
  // NEW means "arrived after I last looked": a first visit marks everything already there as seen.
  const [newCounts, setNewCounts] = useState({})
  const newTotal = useRef(0)
  const latestSeen = useRef({})
  function readSeen() {
    try { return JSON.parse(localStorage.getItem('respSeen.v3')) || {} } catch { return {} }
  }
  function markSeen(formId) {
    const seen = readSeen()
    // Marked with the newest application's own time, so a wrong PC clock cannot hide later ones.
    for (const id of formId ? [formId] : forms.map(f => f.id)) if (latestSeen.current[id]) seen[id] = latestSeen.current[id]
    try { localStorage.setItem('respSeen.v3', JSON.stringify(seen)) } catch {}
    setNewCounts(prev => formId ? { ...prev, [formId]: 0 } : {})
    newTotal.current = formId ? Math.max(0, newTotal.current - (newCounts[formId] || 0)) : 0
  }
  useEffect(() => {
    if (!forms.length) { setNewCounts({}); newTotal.current = 0; return }
    let active = true
    async function check() {
      const seen = readSeen()
      const first = !seen._start
      if (first) seen._start = new Date(Date.now() - 86400000).toISOString()
      const since = id => seen[id] || seen._start
      const ids = forms.map(f => f.id)
      const oldest = ids.map(since).sort((x, y) => new Date(x) - new Date(y))[0]
      const { data, error } = await supabase.from('responses').select('form_id, submitted_at').in('form_id', ids).gt('submitted_at', oldest).order('submitted_at', { ascending: false }).limit(1000)
      if (error) console.warn('새 신청 확인 실패:', error.message)
      if (!active || error) return
      if (first) {
        // Start from the newest application's own time rather than the PC clock.
        seen._start = (data || []).map(row => row.submitted_at).sort((x, y) => new Date(y) - new Date(x))[0] || new Date().toISOString()
        try { localStorage.setItem('respSeen.v3', JSON.stringify(seen)) } catch {}
      }
      const counts = {}
      for (const row of data || []) {
        if (!latestSeen.current[row.form_id] || new Date(row.submitted_at) > new Date(latestSeen.current[row.form_id])) latestSeen.current[row.form_id] = row.submitted_at
        if (new Date(row.submitted_at) > new Date(since(row.form_id))) counts[row.form_id] = (counts[row.form_id] || 0) + 1
      }
      const total = Object.values(counts).reduce((x, y) => x + y, 0)
      if (total > newTotal.current) showToast(`NEW! 새 신청 ${total}건이 들어왔어요`, 'ok')
      newTotal.current = total
      setNewCounts(counts)
    }
    check()
    // Every 5 seconds while the tab is visible, and at once when the user comes back to it.
    const timer = setInterval(() => { if (!document.hidden) check() }, 5000)
    const onShow = () => { if (!document.hidden) check() }
    document.addEventListener('visibilitychange', onShow)
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', onShow) }
  }, [forms.map(f => f.id).join(',')])

  async function saveGoogleToken() {
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.provider_token || !user) return
      await supabase.from('google_tokens').upsert({
        user_id: user.id, access_token: session.provider_token,
        refresh_token: session.provider_refresh_token || '', updated_at: new Date().toISOString()
      })
    } catch {}
  }

  async function loadForms() {
    const request = ++formsRequest.current
    let timer
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 10000) })
      const data = await Promise.race([getForms(user.id, { includeArchived: true }), timeout])
      if (request !== formsRequest.current) return
      setForms(data || [])
    } catch (e) {
      if (request !== formsRequest.current) return
      showToast(e.message === 'timeout' ? '연결이 느립니다. 새로고침해주세요.' : '폼을 불러오는 데 실패했습니다.', 'fail')
    } finally { clearTimeout(timer); if (request === formsRequest.current) setLoading(false) }
  }

  async function handleImageCleanup() {
    if (cleanupRunning.current) return
    cleanupRunning.current = true
    setImageCleanup({ running: true, completed: 0, total: 0, failures: [] })
    try {
      const result = await optimizeExistingFormImages(user.id, progress => setImageCleanup({ ...progress, running: true }))
      setImageCleanup({ ...result, running: false })
    } catch (err) {
      setImageCleanup({ running: false, failures: [{ title: '이미지 정리', message: err.message || '다시 시도해주세요.' }] })
    } finally {
      cleanupRunning.current = false
    }
  }

  function goDuplicates(e) {
    e?.preventDefault()
    e?.stopPropagation()
    setPanelMode(null)
    navigate('/duplicates')
  }

  // ── 응답 패널 열기
  async function openPanel(form, e) {
    e?.stopPropagation()
    if (isUnlocked) markSeen(form.id)
    if (!isUnlocked) {
      setPanelForm(form)
      setInputPw(''); setPwError('')
      setShowPwModal(true)
      return
    }
    setPanelMode('form')
    await fetchPanelData(form)
  }

  async function fetchPanelData(form) {
    setPanelMode('form')
    setPanelForm(form)
    setPanelLoading(true)
    setPanelData(null)
    try {
      const responses = await getResponsesForForms([form.id], 'id, form_id, answers, submitted_at')
      // 전화번호만 기준으로 중복 감지
      function normPhone(v) { return String(v||'').replace(/[-\s()]/g,'').trim() }
      function isPhone(v) { return /^010\d{8}$/.test(normPhone(v)) }

      const phoneMap = {}
      responses.forEach(r => {
        Object.values(r.answers || {}).forEach(v => {
          if (!isPhone(v)) return
          const n = normPhone(v)
          if (!phoneMap[n]) phoneMap[n] = []
          phoneMap[n].push(r.id)
        })
      })
      // 같은 폼 안에서 같은 번호가 2번 이상인 것만
      const dupeIds = new Set()
      Object.values(phoneMap).forEach(ids => { if (ids.length > 1) ids.forEach(id => dupeIds.add(id)) })
      const dupes = responses.filter(r => dupeIds.has(r.id))
      const deduped = buildDedupedResponses(responses)
      setPanelData({ responses, dupes, deduped })
    } catch { showToast('응답을 불러오지 못했습니다.', 'fail') }
    finally { setPanelLoading(false) }
  }

  // ── 전체 응답 불러오기
  async function fetchAllResp(searchValue = '', { openPanel = true } = {}) {
    const scope = openPanel ? 'active' : formTab
    if (openPanel) {
      setSearch('')
      markSeen(null)
      setPanelMode('all')
      setPanelForm(null)
    }
    if (searchValue) setAllRespSearch(searchValue)
    if (allRespRequest.current?.scope === scope) return
    const request = { scope, version: dataVersion.current }
    allRespRequest.current = request
    setAllRespScope(scope)
    setAllRespLoading(true)
    setAllRespData(null)
    try {
      const scopeForms = scope === 'archived' ? archivedForms : forms
      const data = await getResponsesForForms(scopeForms.map(f => f.id), 'id, form_id, answers, submitted_at, ip_address')
      if (allRespRequest.current !== request || request.version !== dataVersion.current) return
      setAllRespData(data || [])
    } catch { if (allRespRequest.current === request) showToast('전체 응답을 불러오지 못했습니다.', 'fail') }
    finally {
      if (allRespRequest.current === request) { allRespRequest.current = false; setAllRespLoading(false) }
    }
  }


  function getStatsOptions() {
    const options = {}
    if (statsFrom) options.from = dateStartIso(statsFrom)
    if (statsTo) options.to = dateEndIso(statsTo)
    return options
  }

  function getStatsPeriodLabel() {
    if (statsFrom && statsTo) return `${statsFrom} ~ ${statsTo}`
    if (statsFrom) return `${statsFrom} 이후`
    if (statsTo) return `${statsTo}까지`
    return '전체 기간'
  }

  function resetStatsData() {
    setStatsRows(null)
    setStatsResponses([])
    setStatsDupes(null)
    setStatsAiText('')
  }

  function buildStatsRows(responses) {
    const map = new Map(forms.map(f => [f.id, {
      formId: f.id,
      title: f.title || '제목 없음',
      group: f.group_tag || '',
      count: 0,
      firstSubmittedAt: null,
      lastSubmittedAt: null,
      theme_c1: f.theme_c1,
      theme_c2: f.theme_c2,
    }]))

    ;(responses || []).forEach(r => {
      const row = map.get(r.form_id)
      if (!row) return
      row.count += 1
      const t = new Date(r.submitted_at).getTime()
      if (!row.lastSubmittedAt || t > new Date(row.lastSubmittedAt).getTime()) row.lastSubmittedAt = r.submitted_at
      if (!row.firstSubmittedAt || t < new Date(row.firstSubmittedAt).getTime()) row.firstSubmittedAt = r.submitted_at
    })

    return Array.from(map.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count
      return a.title.localeCompare(b.title, 'ko')
    })
  }

  async function fetchStatsReport() {
    const version = dataVersion.current
    setPanelMode('stats')
    setPanelForm(null)
    setStatsLoading(true)
    setStatsAiText('')
    try {
      const responses = await getResponsesForForms(forms.map(f => f.id), 'id, form_id, answers, submitted_at', getStatsOptions())
      if (version !== dataVersion.current) return null
      const dupeAnalysis = buildDuplicateAnalysis(responses || [], forms)
      const rows = buildStatsRows(responses || []).map(row => ({
        ...row,
        ...(dupeAnalysis.perFormStats[row.formId] || { uniqueApplicants: row.count, duplicateResponses: 0, duplicatePhoneCount: 0, sameFormDuplicateResponses: 0, crossFormDuplicateResponses: 0 })
      }))
      setStatsResponses(responses || [])
      setStatsRows(rows)
      setStatsDupes(dupeAnalysis)
      return { responses: responses || [], rows, dupes: dupeAnalysis }
    } catch (e) {
      if (version === dataVersion.current) showToast('전체 폼 통계를 불러오지 못했습니다.', 'fail')
      return null
    } finally {
      if (version === dataVersion.current) setStatsLoading(false)
    }
  }

  async function ensureStatsReport() {
    if (statsRows) return { responses: statsResponses, rows: statsRows, dupes: statsDupes || buildDuplicateAnalysis(statsResponses || [], forms) }
    return await fetchStatsReport()
  }

  async function downloadAllFormsCsv() {
    const report = await ensureStatsReport()
    if (!report) return
    const { responses } = report
    if (!responses.length) return showToast('다운로드할 응답이 없습니다.', 'fail')

    const formMap = Object.fromEntries(forms.map(f => [f.id, f]))
    const dupeAnalysis = report.dupes || buildDuplicateAnalysis(responses || [], forms)
    const keys = orderAnswerKeys([...new Set(responses.flatMap(r => Object.keys(r.answers || {}).filter(k => !k.startsWith('_'))))], responses)
    const header = ['폼명', '그룹', '제출일시', '전화번호', '중복여부', '중복구분', '동일번호 전체응답수', '동일번호 참여폼수', '같은폼 동일번호 응답수', ...keys]
    const rows = responses.map(r => {
      const f = formMap[r.form_id] || {}
      const submitted = new Date(r.submitted_at).toLocaleString('ko-KR')
      const info = dupeAnalysis.infoByResponse.get(r.id)
      const phone = info?.formattedPhone || extractPhonesFromAnswers(r.answers)[0] || ''
      return [f.title || '제목 없음', f.group_tag || '', submitted, phone, info?.duplicate ? '중복' : '', info?.kind || '', info?.totalForPhone || '', info?.formCount || '', info?.sameFormCount || '', ...keys.map(k => r.answers?.[k] ?? '')]
    })

    const period = statsFrom || statsTo ? `${safeFilePart(statsFrom || 'start')}_${safeFilePart(statsTo || 'end')}` : 'all'
    downloadCsv(`전체폼_응답_${period}.csv`, [header, ...rows])
    showToast('CSV 다운로드를 시작했습니다.', 'ok')
  }

  async function downloadFormCountCsv() {
    const report = await ensureStatsReport()
    if (!report) return
    const header = ['폼명', '그룹', '전체 응답 수', '중복 제외 신청자 수', '중복 관련 응답 수', '중복 전화번호 수', '같은폼 중복 응답 수', '다른폼 중복 응답 수', '첫 신청', '최근 신청']
    const rows = report.rows.map(row => [
      row.title,
      row.group,
      row.count,
      row.uniqueApplicants ?? row.count,
      row.duplicateResponses || 0,
      row.duplicatePhoneCount || 0,
      row.sameFormDuplicateResponses || 0,
      row.crossFormDuplicateResponses || 0,
      row.firstSubmittedAt ? new Date(row.firstSubmittedAt).toLocaleString('ko-KR') : '',
      row.lastSubmittedAt ? new Date(row.lastSubmittedAt).toLocaleString('ko-KR') : '',
    ])
    const period = statsFrom || statsTo ? `${safeFilePart(statsFrom || 'start')}_${safeFilePart(statsTo || 'end')}` : 'all'
    downloadCsv(`전체폼_응답수_${period}.csv`, [header, ...rows])
    showToast('응답 수 CSV 다운로드를 시작했습니다.', 'ok')
  }

  async function runGeminiSummary() {
    const version = dataVersion.current
    const report = await ensureStatsReport()
    if (!report) return
    setStatsAiLoading(true)
    setStatsAiText('')
    try {
      const res = await fetch('/.netlify/functions/gemini-summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          periodLabel: getStatsPeriodLabel(),
          totalForms: forms.length,
          totalResponses: report.responses.length,
          duplicateSummary: (report.dupes || buildDuplicateAnalysis(report.responses || [], forms)).summary,
          duplicateGroups: (report.dupes || buildDuplicateAnalysis(report.responses || [], forms)).groups.slice(0, 80),
          rows: report.rows,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (version !== dataVersion.current) return
      if (!res.ok) throw new Error(data.error || 'Gemini 요약 실패')
      setStatsAiText(data.text || '요약 결과가 없습니다.')
    } catch (e) {
      if (version === dataVersion.current) setStatsAiText(`Gemini 요약 실패: ${e.message}`)
    } finally {
      if (version === dataVersion.current) setStatsAiLoading(false)
    }
  }

  function handleStatsClick() {
    if (panelMode === 'stats') { setPanelMode(null); return }
    if (!isUnlocked) {
      setPendingAction('stats')
      setInputPw('')
      setPwError('')
      setShowPwModal(true)
      return
    }
    fetchStatsReport()
  }

  function handleDashboardSearchChange(value) {
    setSearch(value)
    const phoneQuery = normalizePhone(value)
    const isPhoneLikeSearch = /^\d+$/.test(phoneQuery) && phoneQuery.length > 0
    if (!isPhoneLikeSearch) setAllRespSearch('')
    if (isPhoneLikeSearch) {
      setAllRespSearch(value)
      setPanelMode(null)
      setPanelForm(null)
    }
    if (!canSearchPhoneQuery(phoneQuery)) {
      if (!phoneQuery) setAllRespSearch('')
      return
    }
    if (!isUnlocked) {
      setPendingAction('phoneSearch')
      setInputPw('')
      setPwError('')
      setShowPwModal(true)
      return
    }
    if (allRespData && allRespScope === formTab) return
    fetchAllResp(value, { openPanel: false })
  }

  function runAfterUnlock() {
    const action = pendingAction
    setPendingAction(null)
    if (action === 'stats') return fetchStatsReport()
    if (action === 'all') return fetchAllResp(allRespSearch || search)
    if (action === 'phoneSearch') return fetchAllResp(allRespSearch || search, { openPanel: false })
    if (targetFormId) {
      navigate(`${RESULTS_PATH}/${targetFormId}`)
      setTargetFormId(null)
      return
    }
    if (panelForm) return fetchPanelData(panelForm)
    return fetchAllResp()
  }

  // ── 그룹 편집
  function startGroup(form, e) {
    e.stopPropagation()
    setEditingGroup(form.id)
    setGroupVal(form.group_tag || '')
    setTimeout(() => groupRef.current?.focus(), 50)
  }
  async function saveGroup(formId) {
    try {
      await supabase.from('forms').update({ group_tag: groupVal.trim() || null }).eq('id', formId)
      setForms(prev => prev.map(f => f.id === formId ? { ...f, group_tag: groupVal.trim() || null } : f))
    } catch {}
    setEditingGroup(null)
  }

  function changeFormTab(next) {
    if (next === formTab) return
    setFormTab(next)
    setGroupFilter('전체')
    sessionStorage.setItem('groupFilter', '전체')
    setSearch('')
    setAllRespSearch('')
    allRespRequest.current = false
    setAllRespData(null)
    setAllRespLoading(false)
    setPanelMode(null)
    setPanelForm(null)
  }

  async function handleArchive(form, e) {
    e.stopPropagation()
    if (archiveRequests.current.has(form.id)) return
    archiveRequests.current.add(form.id)
    setArchiving(prev => ({ ...prev, [form.id]: true }))
    try {
      const updated = await setFormArchived(user.id, form.id, !form.archived_at)
      formsRequest.current++
      dataVersion.current++
      setForms(prev => prev.map(f => f.id === form.id ? { ...f, ...updated } : f))
      setPanelMode(null)
      setPanelForm(null)
      setSearch('')
      setAllRespSearch('')
      setGroupFilter('전체')
      sessionStorage.setItem('groupFilter', '전체')
      showToast(form.archived_at ? '사용 중인 폼으로 복원했습니다.' : '안 쓰는 폼으로 옮겼습니다.', 'ok')
    } catch { showToast('폼을 옮기지 못했습니다. 다시 시도해주세요.', 'fail') }
    finally {
      archiveRequests.current.delete(form.id)
      setArchiving(prev => ({ ...prev, [form.id]: false }))
    }
  }

  async function handleDuplicate(form, e) {
    e.stopPropagation()
    if (!confirm('이 폼의 질문지를 복제할까요?')) return
    setDuplicating(prev => ({ ...prev, [form.id]: true }))
    try {
      const copied = await duplicateForm(user.id, form.id)
      setForms(prev => [{ ...copied, questions: copied.questions ? Array(copied.questions.length) : [] }, ...prev])
      showToast('폼 질문지가 복제되었습니다.', 'ok')
      navigate(`/builder/${copied.id}`)
    } catch {
      showToast('복제 중 오류가 발생했습니다.', 'fail')
    } finally {
      setDuplicating(prev => ({ ...prev, [form.id]: false }))
    }
  }

  async function handlePublish(form, e) {
    e.stopPropagation()
    setPublishing(prev => ({ ...prev, [form.id]: true }))
    try {
      if (form.is_published) {
        await unpublishForm(form.id)
        setForms(prev => prev.map(f => f.id === form.id ? { ...f, is_published: false } : f))
        showToast('비공개로 변경되었습니다.', 'ok')
      } else {
        const updated = await publishForm(form.id, form.title)
        setForms(prev => prev.map(f => f.id === form.id ? { ...f, ...updated } : f))
        showToast('🎉 폼이 공개되었습니다!', 'ok')
      }
    } catch { showToast('오류가 발생했습니다.', 'fail') }
    finally { setPublishing(prev => ({ ...prev, [form.id]: false })) }
  }

  function copyShareLink(form, e) {
    e.stopPropagation()
    navigator.clipboard.writeText(`${window.location.origin}/f/${form.slug}`)
    showToast('✅ 링크 복사 완료!', 'ok')
  }

  async function handleSheetConnect(form, e) {
    e.stopPropagation()
    try {
      // Apps Script URL + 백업 시트로 연결
      const scriptUrl = 'https://script.google.com/macros/s/AKfycby-KqvP9P5agWpkwa_GgH9xKaVQHzwbRZ_JerZOQ-fyHa1SpzRk5jZNSWfMCeg_LctKWw/exec'
      const sheetUrl = 'https://docs.google.com/spreadsheets/d/14BpX7cxcKVrw2LF0bQWW9CNjmBcY7HVj7HcQNaaSPL0/edit'
      await supabase.from('forms').update({ sheet_id: 'backup', sheet_url: sheetUrl }).eq('id', form.id)
      // 폼 settings에 scriptUrl 저장
      const form_data = forms.find(f => f.id === form.id)
      const settings = { ...(form_data?.settings || {}), scriptUrl }
      await supabase.from('forms').update({ settings }).eq('id', form.id)
      setForms(prev => prev.map(f => f.id === form.id ? { ...f, sheet_id: 'backup', sheet_url: sheetUrl, settings } : f))
      showToast('✅ 백업 시트 연결 완료!', 'ok')
      window.open(sheetUrl, '_blank')
    } catch (err) {
      showToast('연결 실패: ' + err.message, 'fail')
    }
  }

  async function handleSheetDisconnect(formId, e) {
    e.stopPropagation()
    if (!confirm('시트 연결을 해제할까요?')) return
    await supabase.from('forms').update({ sheet_id: null, sheet_url: null }).eq('id', formId)
    setForms(prev => prev.map(f => f.id === formId ? { ...f, sheet_id: null, sheet_url: null } : f))
    showToast('시트 연결이 해제되었습니다.', 'ok')
  }

  function startMemo(form, e) {
    e.stopPropagation()
    setEditingMemo(form.id)
    setMemoVal(form.memo || '')
    setTimeout(() => memoRef.current?.focus(), 50)
  }
  async function saveMemo(formId) {
    try {
      await supabase.from('forms').update({ memo: memoVal }).eq('id', formId)
      setForms(prev => prev.map(f => f.id === formId ? { ...f, memo: memoVal } : f))
    } catch { showToast('저장 실패', 'fail') }
    setEditingMemo(null)
  }

  function startTitle(form, e) {
    e.stopPropagation()
    setEditingTitle(form.id)
    setTitleVal(form.title)
    setTimeout(() => titleRef.current?.focus(), 50)
  }
  async function saveTitle(formId) {
    if (!titleVal.trim()) return setEditingTitle(null)
    try {
      await supabase.from('forms').update({ title: titleVal, updated_at: new Date().toISOString() }).eq('id', formId)
      setForms(prev => prev.map(f => f.id === formId ? { ...f, title: titleVal } : f))
      showToast('제목이 변경되었습니다.', 'ok')
    } catch { showToast('저장 실패', 'fail') }
    setEditingTitle(null)
  }

  function showToast(msg, type) {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3000)
  }
  function formatDate(d) {
    if (!d) return ''
    return new Date(d).toLocaleDateString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  function formatDateShort(d) {
    if (!d) return ''
    return new Date(d).toLocaleDateString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  function formatDateFull(d) {
    if (!d) return ''
    return new Date(d).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }

  // ── 암호 관련
  function handleAdminAction() {
    if (isUnlocked) { setOldPw(''); setNewPw(''); setShowSetPwModal(true) }
    else { setInputPw(''); setPwError(''); setShowPwModal(true) }
  }

  function submitPassword(afterUnlock) {
    if (!inputPw) {
      setPwError('비밀번호를 입력해주세요.')
      return
    }
    if (inputPw === currentAdminPw) {
      setIsUnlocked(true)
      sessionStorage.setItem(ADMIN_UNLOCK_STORAGE_KEY, ADMIN_UNLOCK_VERSION)
      setShowPwModal(false)
      setPwError('')
      if (afterUnlock) afterUnlock()
      else runAfterUnlock()
    } else {
      setPwError('비밀번호가 일치하지 않습니다.')
    }
  }

  async function saveNewPassword() {
    if (oldPw !== currentAdminPw) return setPwError('기존 암호가 일치하지 않습니다.')
    if (newPw.length < 4) return setPwError('새 암호는 4자리 이상 입력해주세요.')
    try {
      await supabase.auth.updateUser({ data: { admin_pw: newPw } })
      showToast('암호가 변경되었습니다.', 'ok')
      setShowSetPwModal(false)
    } catch { setPwError('암호 변경 중 오류가 발생했습니다.') }
  }

  // ── 그룹 목록
  const allGroups = useMemo(
    () => ['전체', ...Array.from(new Set(visibleForms.map(f => f.group_tag).filter(Boolean)))],
    [visibleForms]
  )
  const formById = useMemo(() => new Map(allForms.map(form => [form.id, form])), [allForms])
  const filtered = useMemo(() => {
    const query = search.toLowerCase()
    return visibleForms.filter(f => {
      const matchSearch = f.title?.toLowerCase().includes(query) ||
        f.memo?.toLowerCase().includes(query) ||
        f.group_tag?.toLowerCase().includes(query)
      const matchGroup = groupFilter === '전체' || f.group_tag === groupFilter
      return matchSearch && matchGroup
    })
  }, [visibleForms, search, groupFilter])

  // ── 응답 전체 값 정리
  function getFirstAnswers(r, form) {
    const entries = Object.entries(r.answers || {})
      .filter(([k, v]) => !k.startsWith('_') && v != null && String(formatAnswerValue(v)).trim())
      .map(([k, v]) => [normalizeAnswerLabel(k, form), formatAnswerValue(v), k])
      .sort((a, b) => answerPriority(a[0]) - answerPriority(b[0]) || a[0].localeCompare(b[0], 'ko'))
    const byKey = new Map(entries.map(entry => [entry[2], entry]))
    return orderAnswerKeys([...byKey.keys()], [r]).map(key => byKey.get(key))
  }

  const allResponseSearchResults = useMemo(() => {
    const query = normalizePhone(allRespSearch)
    if (!canSearchPhoneQuery(query) || !allRespData) return []
    return allRespData
      .filter(r => {
        const form = formById.get(r.form_id)
        return form && Boolean(form.archived_at) === (allRespScope === 'archived')
      })
      .map(r => {
        const phones = extractPhonesFromAnswers(r.answers)
        const matchPhone = phones.some(phone => matchesPhoneQuery(phone, query))
        if (!matchPhone) return null
        const form = formById.get(r.form_id) || {}
        return { response: r, form, phones }
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.response.submitted_at) - new Date(a.response.submitted_at))
  }, [allRespData, allRespSearch, allRespScope, formById])

  const displayedPhoneSearchResults = allResponseSearchResults.slice(0, MAX_PHONE_SEARCH_RESULTS)
  const isAllRespSearchTooShort = allRespSearch && !canSearchPhoneQuery(normalizePhone(allRespSearch))
  const dashboardPhoneQuery = normalizePhone(search)
  const isDashboardPhoneSearch = /^\d+$/.test(dashboardPhoneQuery) && dashboardPhoneQuery.length > 0
  const visibleAllResponses = allRespSearch
    ? displayedPhoneSearchResults.map(item => item.response)
    : (allRespData || []).slice(0, MAX_ALL_RESPONSE_PREVIEW)

  return (
    <div className={`${s.wrap} ${panelMode ? s.wrapPanelOpen : ''}`}>
      {/* ── 헤더 */}
      <header className={s.header}>
        <div className={s.headerLeft} onClick={() => navigate('/')}>
          <div className={s.logoMark}>✦</div>
          <span className={s.logoText}>폼 빌더</span>
        </div>
        <div className={s.headerRight}>
          <button className={`${s.adminBtn} ${isUnlocked ? s.unlocked : ''}`} onClick={handleAdminAction}>
            {isUnlocked ? '암호 변경' : '🔒 잠금 해제'}
          </button>
          <button type="button" className={s.aiCalcBtn || s.statsBtn} onClick={() => navigate('/ai-calc')}>AI 계산</button>
          <button type="button" className={s.dupeBtn} onClick={goDuplicates}>중복 체크</button>
          <button className={`${s.allRespBtn} ${panelMode === 'all' ? s.allRespBtnOn : ''}`}
            onClick={() => {
              if (panelMode === 'all') { setPanelMode(null); return }
              if (!isUnlocked) { setPendingAction('all'); setInputPw(''); setPwError(''); setShowPwModal(true); return }
              fetchAllResp()
            }}>
            {isUnlocked ? '전체 응답' : '🔒 전체 응답'}
          </button>
          <button className={`${s.statsBtn} ${panelMode === 'stats' ? s.statsBtnOn : ''}`} onClick={handleStatsClick}>
            {isUnlocked ? '통계/CSV' : '🔒 통계/CSV'}
          </button>
          <div className={s.userChip}>
            {user?.user_metadata?.avatar_url && <img src={user.user_metadata.avatar_url} className={s.avatar} alt="" />}
            <span>{user?.user_metadata?.full_name || user?.email}</span>
          </div>
          <button className={s.themeToggle} onClick={toggle} title="테마 전환">{theme === 'dark' ? '☀️' : '🌙'}</button>
          <button className="btn btn-ghost btn-sm" onClick={async () => { await signOut(); navigate('/') }}>로그아웃</button>
        </div>
      </header>

      <div className={s.body}>
        <main className={s.main}>
          {/* 상단 */}
          <div className={s.topRow}>
            <div className={s.topLeft}>
              <h1 className={s.pageTitle}>내 폼</h1>
              <span className={s.formCount}>{visibleForms.length}개</span>
            </div>
            <div className={s.topRight}>
              <button className="btn btn-ghost" onClick={handleImageCleanup} disabled={imageCleanup?.running}>이미지 정리</button>
              <div className={s.searchWrap}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={s.searchIco}><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
                <input className={s.searchInp} value={search} onChange={e => handleDashboardSearchChange(e.target.value)} placeholder="제목, 메모, 그룹, 번호 앞 4자리 검색..." />
              </div>
              <button className="btn btn-primary" onClick={() => navigate('/builder')}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14"/></svg>
                새 폼 만들기
              </button>
            </div>
          </div>

          <div className={s.formTabs} role="tablist" aria-label="폼 보관함">
            <button type="button" role="tab" aria-selected={formTab === 'active'}
              className={s.formTab} onClick={() => changeFormTab('active')}>
              사용 중 <span>{forms.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={formTab === 'archived'}
              className={s.formTab} onClick={() => changeFormTab('archived')}>
              <Archive size={16} aria-hidden="true" /> 안 쓰는 폼 <span>{archivedForms.length}</span>
            </button>
          </div>

          {/* 그룹 필터 탭 */}
          {allGroups.length > 1 && !isDashboardPhoneSearch && (
            <div className={s.groupTabs}>
              {allGroups.map(g => (
                <button key={g} className={`${s.groupTab} ${groupFilter === g ? s.groupTabOn : ''}`} onClick={() => { setGroupFilter(g); sessionStorage.setItem('groupFilter', g) }}>
                  {g}
                  {g !== '전체' && <span className={s.groupTabCount}>{visibleForms.filter(f => f.group_tag === g).length}</span>}
                </button>
              ))}
            </div>
          )}

          {isDashboardPhoneSearch ? (
            <section className={s.mainSearchResults}>
              <div className={s.mainSearchHeader}>
                <div>
                  <span className={s.mainSearchKicker}>번호 검색</span>
                  <h2>{search}</h2>
                  <p>
                    {isAllRespSearchTooShort
                      ? '010만 입력하면 너무 많아서, 010 뒤 앞자리 4개부터 찾습니다.'
                      : allRespLoading
                        ? '응답을 불러오는 중입니다.'
                        : `${allResponseSearchResults.length}건 찾음 · 최대 ${MAX_PHONE_SEARCH_RESULTS}건 표시`}
                  </p>
                </div>
                <button className={s.mainSearchClear} onClick={() => { setSearch(''); setAllRespSearch('') }}>검색 지우기</button>
              </div>

              {isAllRespSearchTooShort ? (
                <div className={s.mainSearchEmpty}>예: 1234 또는 0101234처럼 입력해 주세요.</div>
              ) : allRespLoading ? (
                <div className={s.loadWrap}><div className={s.spinner}></div></div>
              ) : allResponseSearchResults.length === 0 ? (
                <div className={s.mainSearchEmpty}>검색된 신청이 없습니다.</div>
              ) : (
                <div className={s.mainResultGrid}>
                  {displayedPhoneSearchResults.map(item => (
                    <div
                      key={item.response.id}
                      className={s.phoneResultCard}
                      style={{ '--form-c1': item.form.theme_c1 || '#7c6cfc', '--form-c2': item.form.theme_c2 || '#c084fc' }}
                    >
                      <div className={s.phoneResultAccent} />
                      <div className={s.phoneResultHead}>
                        <span className={s.phoneResultForm}>{item.form.title || '제목 없음'}</span>
                        <span className={s.phoneResultTime}>{formatDateFull(item.response.submitted_at)}</span>
                      </div>
                      <strong className={s.phoneResultNumber}>{item.phones.map(formatPhone).join(', ') || '번호 없음'}</strong>
                      <div className={s.phoneResultMeta}>
                        <span>DB: {item.form.group_tag || item.form.memo || '미지정'}</span>
                        <span>응답 ID: {String(item.response.id).slice(0, 8)}</span>
                        <span className={s.phoneResultIp}>IP: {item.response.ip_address || '기록 없음'}</span>
                      </div>
                      <div className={s.phoneAnswerPreview}>
                        {getFirstAnswers(item.response, item.form).map(([k, v, rawKey]) => (
                          <div key={rawKey || k}>
                            <span>{k}</span>
                            <b>{v}</b>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : loading ? (
            <div className={s.loadWrap}><div className={s.spinner}></div></div>
          ) : visibleForms.length === 0 ? (
            <div className={s.emptyWrap}>
              <div className={s.emptyIco}>{formTab === 'archived' ? <Archive size={28} aria-hidden="true" /> : '✦'}</div>
              <h2>{formTab === 'archived' ? '안 쓰는 폼이 없습니다' : '사용 중인 폼이 없습니다'}</h2>
              {formTab === 'active' && <button className="btn btn-primary btn-lg" style={{ marginTop: 20 }} onClick={() => navigate('/builder')}>새 폼 만들기</button>}
            </div>
          ) : (
            <div className={s.grid}>
              {formTab === 'active' && <div className={s.newCard} onClick={() => navigate('/builder')}>
                <div className={s.newIco}>+</div>
                <span>새 폼 만들기</span>
              </div>}

              {filtered.map(form => (
                <div key={form.id} data-form-id={form.id} className={`${s.formCard} ${panelForm?.id === form.id ? s.formCardActive : ''}`}>
                  {/* 컬러 헤더 */}
                  <div className={s.cardTop} style={{ background: `linear-gradient(135deg,${form.theme_c1},${form.theme_c2})` }}>
                    <div className={s.cardTopRow}>
                      <span className={s.qBadge}>{form.questions?.length || 0}문항</span>
                      {form.is_published
                        ? <span className={s.pubBadge}>● 공개중</span>
                        : <span className={s.draftBadge}>초안</span>
                      }
                    </div>
                  </div>

                  <div className={s.cardBody}>
                    {/* 제목 */}
                    {editingTitle === form.id ? (
                      <input ref={titleRef} className={`${s.titleEdit} inp`} value={titleVal}
                        onChange={e => setTitleVal(e.target.value)}
                        onBlur={() => saveTitle(form.id)}
                        onKeyDown={e => e.key === 'Enter' && saveTitle(form.id)}
                        onClick={e => e.stopPropagation()} />
                    ) : (
                      <div className={s.cardTitle} onClick={e => startTitle(form, e)} title="클릭해서 제목 수정">
                        {!form.archived_at && newCounts[form.id] > 0 && <span className={s.newBadge}>NEW! 신청 {newCounts[form.id]}</span>}
                        {form.title || '제목 없음'}
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={s.editIco}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                      </div>
                    )}

                    {/* 그룹 태그 */}
                    {editingGroup === form.id ? (
                      <input ref={groupRef} className={s.groupEdit} value={groupVal}
                        onChange={e => setGroupVal(e.target.value)}
                        onBlur={() => saveGroup(form.id)}
                        onKeyDown={e => e.key === 'Enter' && saveGroup(form.id)}
                        onClick={e => e.stopPropagation()}
                        placeholder="그룹명 입력 (예: 코인채널, 주식채널)" />
                    ) : (
                      <div className={s.groupTagWrap} onClick={e => startGroup(form, e)}>
                        {form.group_tag
                          ? <span className={s.groupTag}>📁 {form.group_tag}</span>
                          : <span className={s.groupTagEmpty}>+ 그룹 설정</span>
                        }
                      </div>
                    )}

                    {/* 메모 */}
                    {editingMemo === form.id ? (
                      <input ref={memoRef} className={`${s.memoEdit} inp`} value={memoVal}
                        onChange={e => setMemoVal(e.target.value)}
                        placeholder="내부 메모 (나만 보여요)..."
                        onBlur={() => saveMemo(form.id)}
                        onKeyDown={e => e.key === 'Enter' && saveMemo(form.id)}
                        onClick={e => e.stopPropagation()} />
                    ) : (
                      <div className={s.memo} onClick={e => startMemo(form, e)}>
                        {form.memo
                          ? <span className={s.memoText}>📝 {form.memo}</span>
                          : <span className={s.memoEmpty}>+ 내부 메모 추가</span>
                        }
                      </div>
                    )}

                    <div className={s.cardDate}>{formatDate(form.updated_at)}</div>
                  </div>

                  <div className={s.cardActions}>
                    <div className={s.actionRow}>
                      <button className={`${s.actionBtn} ${s.actionBtnPrimary}`} onClick={() => navigate(`/builder/${form.id}`)}>편집</button>
                      {/* 응답 미리보기 — 패널 열기 */}
                      <button className={`${s.actionBtn} ${s.actionBtnPanel} ${panelForm?.id === form.id ? s.actionBtnPanelOn : ''}`}
                        onClick={e => panelForm?.id === form.id ? setPanelForm(null) : openPanel(form, e)}>
                        {panelForm?.id === form.id ? '✕ 닫기' : (isUnlocked ? '응답 보기' : '🔒 응답 보기')}
                      </button>
                    </div>
                    <div className={s.actionRow}>
                      <button className={`${s.actionBtn} ${s.actionBtnResp}`} onClick={e => {
                        e.stopPropagation()
                        if (!isUnlocked) { setInputPw(''); setPwError(''); setTargetFormId(form.id); setShowPwModal(true); return }
                        markSeen(form.id)
                        navigate(`${RESULTS_PATH}/${form.id}`)
                      }}>
                        {isUnlocked ? '전체 응답' : '🔒 전체 응답'}
                      </button>
                      <button className={`${s.actionBtn} ${form.is_published ? s.actionBtnWarning : s.actionBtnSuccess}`}
                        onClick={e => handlePublish(form, e)} disabled={publishing[form.id]}>
                        {publishing[form.id] ? '...' : form.is_published ? '비공개 전환' : '발행'}
                      </button>
                    </div>
                    <div className={s.actionRow}>
                      {form.is_published && (
                        <button className={s.actionBtn} onClick={e => copyShareLink(form, e)}>링크 복사</button>
                      )}
                      <button className={s.actionBtn} onClick={e => handleDuplicate(form, e)} disabled={duplicating[form.id]}>
                        {duplicating[form.id] ? '복제중...' : '복제'}
                      </button>
                      <span className={s.sheetConnected}>시트 백업 연결됨</span>
                      <button type="button" className={`${s.actionBtn} ${s.archiveAction}`}
                        title={form.archived_at ? '사용 중으로 복원' : '안 쓰는 폼으로 이동'}
                        aria-label={form.archived_at ? '사용 중으로 복원' : '안 쓰는 폼으로 이동'}
                        disabled={archiving[form.id]} onClick={e => handleArchive(form, e)}>
                        {form.archived_at ? <ArchiveRestore size={17} aria-hidden="true" /> : <Archive size={17} aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>

        {/* ── 우측 패널 (폼별 or 전체) */}
        {panelMode && (
          <aside className={s.panel}>

            {/* ── 폼별 응답 패널 */}
            {panelMode === 'form' && panelForm && (<>
              <div className={s.panelHeader}>
                <div className={s.panelTitle}>
                  <span>{panelForm.title}</span>
                  {panelData && <span className={s.panelCount}>{panelData.responses.length}개 응답</span>}
                </div>
                <div className={s.panelHeaderRight}>
                  <button className={s.panelFullBtn} onClick={() => {
                  if (!isUnlocked) { setInputPw(''); setPwError(''); setTargetFormId(panelForm.id); setShowPwModal(true); return }
                  navigate(`${RESULTS_PATH}/${panelForm.id}`)
                }}>전체보기 ↗</button>
                  <button className={s.panelClose} onClick={() => { setPanelMode(null); setPanelForm(null) }}>✕</button>
                </div>
              </div>
              <div className={s.panelTabs}>
                <button className={`${s.panelTab} ${panelTab === 'recent' ? s.panelTabOn : ''}`} onClick={() => setPanelTab('recent')}>최근 응답</button>
                <button className={`${s.panelTab} ${panelTab === 'dupes' ? s.panelTabOn : ''}`} onClick={() => setPanelTab('dupes')}>
                  중복 의심
                  {panelData?.dupes.length > 0 && <span className={s.dupeBadge}>{panelData.dupes.length}</span>}
                </button>
                <button className={`${s.panelTab} ${panelTab === 'deduped' ? s.panelTabOn : ''}`} onClick={() => setPanelTab('deduped')}>
                  중복 제외
                  {panelData?.deduped && <span className={s.dupeBadge}>{panelData.deduped.length}</span>}
                </button>
              </div>
              <div className={s.panelBody}>
                {panelLoading ? (
                  <div className={s.panelLoading}><div className={s.spinner}></div></div>
                ) : !panelData ? null : panelTab === 'recent' ? (
                  panelData.responses.length === 0 ? (
                    <div className={s.panelEmpty}>아직 응답이 없습니다</div>
                  ) : panelData.responses.map((r, i) => (
                    <div key={r.id} className={s.respItem}>
                      <div className={s.respItemHead}>
                        <span className={s.respNum}>#{panelData.responses.length - i}</span>
                        <span className={s.respDate}>{formatDateShort(r.submitted_at)}</span>
                        {panelData.dupes.find(d => d.id === r.id) && <span className={s.dupeTag}>중복</span>}
                      </div>
                      {getFirstAnswers(r, panelForm).map(([k, v, rawKey]) => (
                        <div key={rawKey || k} className={s.respRow}>
                          <span className={s.respKey}>{k}</span>
                          <span className={s.respVal}>{v}</span>
                        </div>
                      ))}
                    </div>
                  ))
                ) : panelTab === 'deduped' ? (
                  panelData.deduped.length === 0 ? (
                    <div className={s.panelEmpty}>표시할 응답이 없습니다</div>
                  ) : panelData.deduped.map((r, i) => (
                    <div key={r.id} className={s.respItem}>
                      <div className={s.respItemHead}>
                        <span className={s.respNum}>#{panelData.deduped.length - i}</span>
                        <span className={s.respDate}>{formatDateShort(r.submitted_at)}</span>
                      </div>
                      {getFirstAnswers(r, panelForm).map(([k, v, rawKey]) => (
                        <div key={rawKey || k} className={s.respRow}>
                          <span className={s.respKey}>{k}</span>
                          <span className={s.respVal}>{v}</span>
                        </div>
                      ))}
                    </div>
                  ))
                ) : (
                  panelData.dupes.length === 0 ? (
                    <div className={s.panelEmpty}>✅ 중복 의심 응답 없음</div>
                  ) : panelData.dupes.map((r, i) => (
                    <div key={r.id} className={`${s.respItem} ${s.respItemDupe}`}>
                      <div className={s.respItemHead}>
                        <span className={s.dupeTag}>중복</span>
                        <span className={s.respDate}>{formatDateShort(r.submitted_at)}</span>
                      </div>
                      {getFirstAnswers(r, panelForm).map(([k, v, rawKey]) => (
                        <div key={rawKey || k} className={s.respRow}>
                          <span className={s.respKey}>{k}</span>
                          <span className={s.respVal}>{v}</span>
                        </div>
                      ))}
                    </div>
                  ))
                )}
              </div>
            </>)}


            {/* ── 전체 폼 통계 / 기간 CSV / Gemini 요약 패널 */}
            {panelMode === 'stats' && (<>
              <div className={s.panelHeader}>
                <div className={s.panelTitle}>
                  <span>전체 폼 중복 체크 / CSV</span>
                  <span className={s.panelCount}>{getStatsPeriodLabel()}</span>
                </div>
                <div className={s.panelHeaderRight}>
                  <button className={s.panelClose} onClick={() => setPanelMode(null)}>✕</button>
                </div>
              </div>
              <div className={s.panelBody}>
                <div className={s.statsBox}>
                  <div className={s.statsLabel}>기간 설정</div>
                  <div className={s.dateGrid}>
                    <label>
                      <span>시작일</span>
                      <input type="date" value={statsFrom} onChange={e => { setStatsFrom(e.target.value); resetStatsData() }} />
                    </label>
                    <label>
                      <span>종료일</span>
                      <input type="date" value={statsTo} onChange={e => { setStatsTo(e.target.value); resetStatsData() }} />
                    </label>
                  </div>
                  <div className={s.statsActions}>
                    <button className={s.statsPrimaryBtn} onClick={fetchStatsReport} disabled={statsLoading}>
                      {statsLoading ? '불러오는 중...' : '기간 적용 / 응답 수 파악'}
                    </button>
                    <button className={s.statsGhostBtn} onClick={() => { setStatsFrom(''); setStatsTo(''); resetStatsData() }} disabled={statsLoading}>전체 기간</button>
                  </div>
                </div>

                {statsLoading ? (
                  <div className={s.panelLoading}><div className={s.spinner}></div></div>
                ) : statsRows ? (<>
                  <div className={s.statsSummaryGrid}>
                    <div><b>{forms.length}</b><span>전체 폼</span></div>
                    <div><b>{statsResponses.length}</b><span>전체 응답</span></div>
                    <div><b>{statsDupes?.summary.uniqueApplicants ?? statsResponses.length}</b><span>중복 제외 DB</span></div>
                    <div><b>{statsDupes?.summary.duplicateRemovalCount ?? 0}</b><span>중복 제외 건수</span></div>
                  </div>

                  <div className={s.statsActions}>
                    <button className={s.statsPrimaryBtn} onClick={downloadAllFormsCsv}>전체폼 CSV 다운로드</button>
                    <button className={s.statsGhostBtn} onClick={downloadFormCountCsv}>응답 수 CSV</button>
                  </div>

                  <div className={s.statsActions}>
                    <button className={s.statsPrimaryBtn} onClick={() => navigate('/ai-calc')}>AI 계산 탭에서 중복 DB 계산하기</button>
                  </div>

                  <div className={s.formCountList}>
                    {statsRows.map((row, idx) => (
                      <div key={row.formId} className={s.formCountRow}>
                        <div className={s.formCountRank}>#{idx + 1}</div>
                        <div className={s.formCountInfo}>
                          <div className={s.formCountTitle}>{row.title}</div>
                          <div className={s.formCountMeta}>
                            {row.group ? `📁 ${row.group} · ` : ''}
                            {row.lastSubmittedAt ? `최근 ${formatDateShort(row.lastSubmittedAt)}` : '응답 없음'}
                          </div>
                        </div>
                        <div className={s.formCountNum}>{row.count}</div>
                      </div>
                    ))}
                  </div>
                </>) : (
                  <div className={s.panelEmpty}>기간을 정하고 “기간 적용 / 응답 수 파악”을 눌러주세요.</div>
                )}
              </div>
            </>)}

            {/* ── 전체 응답 패널 */}
            {panelMode === 'all' && (<>
              <div className={s.panelHeader}>
                <div className={s.panelTitle}>
                  <span>전체 응답</span>
                  {allRespData && <span className={s.panelCount}>{allRespData.length}개</span>}
                </div>
                <div className={s.panelHeaderRight}>
                  <button className={s.panelClose} onClick={() => setPanelMode(null)}>✕</button>
                </div>
              </div>
              <div className={s.panelBody}>
                {allRespLoading ? (
                  <div className={s.panelLoading}><div className={s.spinner}></div></div>
                ) : !allRespData ? null : allRespData.length === 0 ? (
                  <div className={s.panelEmpty}>응답이 없습니다</div>
                ) : (<>
                  <div className={s.phoneSearchBox}>
                    <div className={s.phoneSearchLabel}>번호 검색</div>
                    <div className={s.phoneSearchInputWrap}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
                      <input
                        value={allRespSearch}
                        onChange={e => setAllRespSearch(e.target.value)}
                        placeholder="010 뒤 앞자리 4개 입력"
                      />
                      {allRespSearch && <button onClick={() => setAllRespSearch('')}>✕</button>}
                    </div>
                    <div className={s.phoneSearchHint}>
                      {isAllRespSearchTooShort
                        ? '010만 입력하면 너무 많아서, 010 뒤 앞자리 4개부터 찾습니다.'
                        : allRespSearch
                          ? `${allResponseSearchResults.length}건 찾음 · 최대 ${MAX_PHONE_SEARCH_RESULTS}건 표시`
                          : '예: 1234 또는 0101234처럼 입력하면 찾습니다.'}
                    </div>
                  </div>

                  {allRespSearch && (
                    <div className={s.phoneResultList}>
                      {isAllRespSearchTooShort ? (
                        <div className={s.panelEmpty}>번호를 조금 더 입력해 주세요</div>
                      ) : allResponseSearchResults.length === 0 ? (
                        <div className={s.panelEmpty}>검색된 신청이 없습니다</div>
                      ) : displayedPhoneSearchResults.map(item => (
                        <div
                          key={item.response.id}
                          className={`${s.phoneResultCard} ${s.panelResponseCard}`}
                          style={{ '--form-c1': item.form.theme_c1 || '#7c6cfc', '--form-c2': item.form.theme_c2 || '#c084fc' }}
                        >
                          <div className={s.phoneResultAccent} />
                          <div className={s.phoneResultHead}>
                            <span className={s.phoneResultForm}>{item.form.title || '제목 없음'}</span>
                            <span className={s.phoneResultTime}>{formatDateFull(item.response.submitted_at)}</span>
                          </div>
                          <strong className={s.phoneResultNumber}>{item.phones.map(formatPhone).join(', ') || '번호 없음'}</strong>
                          <div className={s.phoneResultMeta}>
                            <span>DB: {item.form.group_tag || item.form.memo || '미지정'}</span>
                            <span>응답 ID: {String(item.response.id).slice(0, 8)}</span>
                            <span className={s.phoneResultIp}>IP: {item.response.ip_address || '기록 없음'}</span>
                          </div>
                          <div className={s.phoneAnswerPreview}>
                            {getFirstAnswers(item.response, item.form).map(([k, v, rawKey]) => (
                              <div key={rawKey || k}>
                                <span>{k}</span>
                                <b>{v}</b>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {allRespSearch ? null : visibleAllResponses.length === 0 ? (
                    <div className={s.panelEmpty}>표시할 응답이 없습니다</div>
                  ) : visibleAllResponses.map((r) => {
                  const form = forms.find(f => f.id === r.form_id)
                  const phones = extractPhonesFromAnswers(r.answers)
                  return (
                    <div
                      key={r.id}
                      className={`${s.phoneResultCard} ${s.panelResponseCard}`}
                      style={{ '--form-c1': form?.theme_c1 || '#7c6cfc', '--form-c2': form?.theme_c2 || '#c084fc' }}
                    >
                      <div className={s.phoneResultAccent} />
                      <div className={s.phoneResultHead}>
                        <span className={s.phoneResultForm}>{form?.title || '제목 없음'}</span>
                        <span className={s.phoneResultTime}>{formatDateShort(r.submitted_at)}</span>
                      </div>
                      <strong className={s.phoneResultNumber}>
                        {r.answers?._response_issue || (phones.length ? phones.map(formatPhone).join(', ') : '번호 없음')}
                      </strong>
                      <div className={s.phoneResultMeta}>
                        <span>DB: {form?.group_tag || form?.memo || '미지정'}</span>
                        <span>응답 ID: {String(r.id).slice(0, 8)}</span>
                        <span className={s.phoneResultIp}>IP: {r.ip_address || '기록 없음'}</span>
                      </div>
                      <div className={s.phoneAnswerPreview}>
                        {getFirstAnswers(r, form).map(([k, v, rawKey]) => (
                          <div key={rawKey || k}>
                            <span>{k}</span>
                            <b>{v}</b>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                })}
                </>)}
              </div>
            </>)}

          </aside>
        )}
      </div>

      {imageCleanup && (
        <div className={s.modalBg}>
          <div className={`${s.modal} ${s.imageCleanupModal}`} role="dialog" aria-modal="true" aria-labelledby="image-cleanup-title">
            <h3 id="image-cleanup-title">{imageCleanup.running ? '이미지 정리 중' : '이미지 정리 결과'}</h3>
            <div role="status" aria-live="polite">
              {imageCleanup.running ? <>
                <p>{imageCleanup.completed} / {imageCleanup.total || '...'}개 폼</p>
                <progress max={imageCleanup.total || 1} value={imageCleanup.completed} aria-label="이미지 정리 진행률" />
              </> : <>
                <p>{imageCleanup.changed || 0}개 폼 정리 완료</p>
                <strong>폼 데이터 {formatBytes(imageCleanup.savedBytes || 0)} 감소</strong>
                {imageCleanup.total === 0 && <p>정리할 이미지가 없습니다.</p>}
              </>}
            </div>
            {imageCleanup.failures.length > 0 && <ul className={s.imageCleanupFailures}>
              {imageCleanup.failures.map((failure, index) => <li key={index}><b>{failure.title}</b><br />{failure.message}</li>)}
            </ul>}
            {!imageCleanup.running && <div className={s.mFoot}>
              {imageCleanup.failures.length > 0 && <button className={s.btnGhostModal} onClick={handleImageCleanup}>다시 시도</button>}
              <button className={s.btnPrimaryModal} onClick={() => setImageCleanup(null)}>닫기</button>
            </div>}
          </div>
        </div>
      )}

      {/* ── 잠금 해제 모달 */}
      {showPwModal && (
        <div className={s.modalBg} onClick={() => setShowPwModal(false)}>
          <div className={s.modal} onClick={e => e.stopPropagation()}>
            <div className={s.mIcon}>🔒</div>
            <h3>관리자 잠금 해제</h3>
            <p>비밀번호를 입력하면 응답을 확인할 수 있습니다.</p>
            <div className={s.pinDots} aria-label="비밀번호 입력 상태">
              {[0,1,2,3].map(i => <span key={i} className={i < inputPw.length ? s.pinDotOn : ''} />)}
            </div>
            <div className={s.pinPad}>
              {PIN_KEYS.map(key => (
                <button key={key} type="button" className={s.pinKey} onClick={() => {
                  setPwError('')
                  if (key === 'clear') return setInputPw('')
                  if (key === 'back') return setInputPw(prev => prev.slice(0, -1))
                  setInputPw(prev => (prev + key).slice(0, 8))
                }}>
                  {key === 'clear' ? '지움' : key === 'back' ? '←' : key}
                </button>
              ))}
            </div>
            {pwError && <div className={s.err}>{pwError}</div>}
            <div className={s.mFoot}>
              <button className={s.btnGhostModal} onClick={() => setShowPwModal(false)}>취소</button>
              <button className={s.btnPrimaryModal} onClick={() => submitPassword(runAfterUnlock)}>확인</button>
            </div>
          </div>
        </div>
      )}

      {/* ── 암호 변경 모달 */}
      {showSetPwModal && (
        <div className={s.modalBg} onClick={() => setShowSetPwModal(false)}>
          <div className={s.modal} onClick={e => e.stopPropagation()}>
            <div className={s.mIcon}>⚙️</div>
            <h3>관리자 암호 변경</h3>
            <p>기존 암호와 새 암호를 입력하세요.</p>
            <input type="password" className={s.pwInp} value={oldPw} onChange={e => { setOldPw(e.target.value); setPwError('') }} placeholder="기존 암호" autoComplete="one-time-code" name="admin-current-passcode" style={{marginBottom:'8px'}} />
            <input type="password" className={s.pwInp} value={newPw} onChange={e => { setNewPw(e.target.value); setPwError('') }} placeholder="새 암호 (4자리 이상)" autoComplete="one-time-code" name="admin-new-passcode" onKeyDown={e => e.key === 'Enter' && saveNewPassword()} />
            {pwError && <div className={s.err}>{pwError}</div>}
            <div className={s.mFoot}>
              <button className={s.btnGhostModal} onClick={() => setShowSetPwModal(false)}>취소</button>
              <button className={s.btnPrimaryModal} onClick={saveNewPassword}>변경하기</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast-wrap show ${toast.type}`}>{toast.msg}</div>}
    </div>
  )
}

