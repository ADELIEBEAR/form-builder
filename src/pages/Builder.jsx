import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { getForm, saveForm, publishForm } from '../lib/supabase'
import { generateFormHTML } from '../lib/generateHTML'
import s from './Builder.module.css'
import { CONCEPT_THEMES, FONTS, resolveThemeId } from '../lib/themes'
import { useTheme } from '../lib/themeContext'
import { supabase as sb } from '../lib/supabase'
import { createAndConnectSheet } from '../lib/googleSheets'
import { formatBytes, getFormImageSettings, uploadFormImage } from '../lib/imageAssets'
import { newQuestionId, normalizeQuestions, remapQuestionBranches, removeQuestionOption } from '../lib/questionModel'
import { LANDING_SAMPLE, FRIENDLY_LOOK } from '../lib/formLook'

const TYPE_LABELS = { short:'단답형', long:'장문형', multiple:'객관식', single:'단일선택', quiz:'퀴즈', phone:'전화번호', email:'이메일', legal:'동의' }
const TYPE_ICONS  = { short:'✏️', long:'📝', multiple:'☑️', single:'🔘', quiz:'🧩', phone:'📱', email:'📧', legal:'📋' }
const mixHex = (a, b, t) => '#' + [1, 3, 5].map(i => Math.round(parseInt(b.slice(i, i + 2), 16) * (1 - t) + parseInt(a.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')
// Runs only inside the editor's preview frame: makes the visible texts editable in place.
const PREVIEW_EDIT_SCRIPT = `<script>(()=>{
const send=d=>parent.postMessage(Object.assign({type:'PV_EDIT'},d),'*');
const make=(el,d)=>{if(!el)return;el.contentEditable='plaintext-only';el.spellcheck=false;el.classList.add('pved');
el.addEventListener('click',e=>e.stopPropagation());
el.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();el.blur();}});
el.addEventListener('input',()=>send(Object.assign({value:el.textContent},d)));};
make(document.querySelector('.stit'),{field:'title'});make(document.querySelector('.fhead b'),{field:'title'});make(document.querySelector('.sdesc'),{field:'startDesc'});
make(document.querySelector('.stag'),{field:'set',key:'startTag'});make(document.querySelector('.sfoot'),{field:'look',key:'footnote'});
document.querySelectorAll('.sbt span').forEach(el=>make(el,{field:'set',key:'startBtnText'}));
document.querySelectorAll('.tick span').forEach(el=>make(el,{field:'look',key:'ticker'}));
document.querySelectorAll('.spts span').forEach((el,i)=>make(el,{field:'point',i}));
document.querySelectorAll('[data-le]').forEach(el=>{const [key,ln,c]=el.dataset.le.split(':');make(el,{field:'land',key,ln:+ln,c:+c});if(+c>=0)return;
el.addEventListener('focus',()=>{el.querySelectorAll('.ac').forEach(m=>m.replaceWith('*'+m.textContent+'*'));el.normalize();});
el.addEventListener('blur',()=>{const d=document.createElement('i');d.textContent=el.textContent;el.innerHTML=d.innerHTML.replace(/\\*([^*]+)\\*/g,'<em class="ac">$1</em>');});});
QS.forEach((q,i)=>{const s=document.getElementById('sl'+i);if(!s)return;
make(s.querySelector('.ct'),{field:'label',q:i});make(s.querySelector('.cs'),{field:'hint',q:i});
s.querySelectorAll('.cg .ci').forEach((c,o)=>{if(c.querySelector('.oi'))return;make(c.querySelector('span'),{field:'option',q:i,o});make(c.querySelector('.od'),{field:'optDesc',q:i,o});make(c.querySelector('.ob'),{field:'optBadge',q:i,o});});});
// A stray click on a start button leaves the landing; this brings the editor back to it.
const ss=document.getElementById('ss');if(ss){const b=document.createElement('button');b.textContent='← 시작 화면으로 돌아가기';
b.style.cssText='position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:99;display:none;padding:10px 18px;border:0;border-radius:99px;background:#111;color:#fff;font:700 12px/1 inherit;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.28)';
b.onclick=()=>{if(anim)return;document.querySelectorAll('.sl').forEach(e=>{e.style.display='none';e.classList.remove('active')});ss.style.display='flex';ss.classList.add('active');cur=-1;HIST.length=0;upUI();scrollTo(0,0);};
document.body.appendChild(b);setInterval(()=>{b.style.display=ss.classList.contains('active')?'none':'block'},250);}
const st=document.createElement('style');st.textContent='.pved{cursor:text;outline:none;border-radius:6px;transition:box-shadow .15s}.pved:hover{box-shadow:0 0 0 2px color-mix(in srgb,var(--c1) 35%,transparent)}.pved:focus{box-shadow:0 0 0 2px var(--c1)}.tick:hover div{animation-play-state:paused}';document.head.appendChild(st);
})()</script>`
const DEFAULT_SETTINGS = {
  animType: 0, conceptTheme: 'default', fontFamily: "'Noto Sans KR',sans-serif",
  useStart: true,
  layout: 'steps', submitBtnText: '제출하기',
  bgBlur: 0,
  bgOverlay: 0.5,
  bgOverlayColor: '#000000',
  allowBack: true, autoNext: false, useConfetti: true, useKb: true,
  startTag: '✦ Form', startBtnText: '시작하기', startDesc: '',
  doneTitle: '제출 완료!', doneDesc: '응답해주셔서 감사합니다 🎉',
  doneCta: '', doneUrl: '', scriptUrl: '',
}

export default function Builder() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { formId } = useParams()

  const [title, setTitle] = useState('')
  const [questions, setQuestions] = useState([])
  const [theme, setTheme] = useState({ c1:'#3b82f6', c2:'#60a5fa' })
  // New forms start on the friendly theme; saved forms keep whatever they stored.
  const [settings, setSettings] = useState(formId ? DEFAULT_SETTINGS : { ...DEFAULT_SETTINGS, conceptTheme: 'clean_warm' })
  const singlePage = settings.layout === 'single'
  const [coverImgData, setCoverImgData] = useState(null)
  const [bgImgData, setBgImgData] = useState(null)
  const [qImgData, setQImgData] = useState({})
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [uploadingImages, setUploadingImages] = useState(0)
  const [currentFormId, setCurrentFormId] = useState(null)
  const [currentSlug, setCurrentSlug] = useState(null)
  const [isPublished, setIsPublished] = useState(false)
  const [toast, setToast] = useState(null)
  const [dragSrc, setDragSrc] = useState(null)
  const [showExport, setShowExport] = useState(false)
  const [showPublishModal, setShowPublishModal] = useState(false)
  const [activeTab, setActiveTab] = useState(0)
  const [designTab, setDesignTab] = useState(0)
  const [pvMode, setPvMode] = useState('mobile')
  const [showSheetModal, setShowSheetModal] = useState(false)
  const [sheetConnecting, setSheetConnecting] = useState(false)
  const { theme: appTheme, toggle: toggleAppTheme } = useTheme()
  const pvRef = useRef(null)
  const pvTimer = useRef(null)
  const pvIdle = useRef(null)
  const pvQuestions = useRef([])
  const pvSelfEdit = useRef(false)
  const lastPreviewHTML = useRef('')
  const autoSaveTimer = useRef(null)
  const saveInFlight = useRef(false)
  const pendingImages = useRef(0)
  const lastSaved = useRef('')
  const formState = useRef(null)
  const loadedId = useRef(null)
  formState.current = { title, questions, theme, settings, bgImgData, coverImgData, qImgData }
  loadedId.current = currentFormId

  useEffect(() => {
    if (!formId || formId === loadedId.current) return
    let active = true
    let expected = JSON.stringify(formState.current)
    function applyForm(form) {
      const imageSettings = getFormImageSettings(form)
      const normalized = normalizeQuestions(form.questions || [], imageSettings.qImgData)
      const nextTheme = { c1: form.theme_c1 || '#3b82f6', c2: form.theme_c2 || '#60a5fa' }
      const nextSettings = { ...DEFAULT_SETTINGS, ...imageSettings, qImgData: normalized.qImgData }
      setTitle(form.title || '')
      setTheme(nextTheme)
      setQuestions(normalized.questions)
      setSettings(nextSettings)
      setBgImgData(imageSettings.bgImgData)
      setCoverImgData(imageSettings.coverImgData)
      setQImgData(normalized.qImgData)
      setCurrentFormId(form.id)
      setCurrentSlug(form.slug)
      setIsPublished(form.is_published)
      expected = JSON.stringify({ title: form.title || '', questions: normalized.questions, theme: nextTheme, settings: nextSettings, bgImgData: imageSettings.bgImgData, coverImgData: imageSettings.coverImgData, qImgData: normalized.qImgData })
    }
    // 세션 캐시 먼저 적용 (즉시 표시)
    try {
      const cached = sessionStorage.getItem('form_' + formId)
      if (cached) applyForm(JSON.parse(cached))
    } catch {}
    // 항상 최신 데이터도 fetch
    getForm(formId).then(form => {
      if (!active) return
      if (JSON.stringify(formState.current) === expected) applyForm(form)
      try { sessionStorage.setItem('form_' + formId, JSON.stringify(form)) } catch {}
    }).catch(() => { if (active) showToast('폼을 불러올 수 없습니다.', 'fail') })
    return () => { active = false }
  }, [formId])

  // 미리보기
  const updatePreview = useCallback(() => {
    if (!pvRef.current) return
    const html = generateFormHTML(
      title,
      questions,
      theme,
      settings,
      { coverImgData, qImgData, bgImgData }
    )
    if (html === lastPreviewHTML.current) return
    lastPreviewHTML.current = html
    // Text typed inside the preview is already on screen there; reloading would drop the caret.
    if (pvSelfEdit.current) { pvSelfEdit.current = false; pvQuestions.current = questions; return }
    // Keep the preview where the editor is working instead of restarting at the first screen.
    let target = null, scrollY = 0
    try {
      const active = pvRef.current.contentDocument?.querySelector('.sl.active')?.id || ''
      if (/^sl\d+$/.test(active)) target = Number(active.slice(2))
      scrollY = Math.round(pvRef.current.contentWindow?.scrollY || 0)
    } catch {}
    const prev = pvQuestions.current
    pvQuestions.current = questions
    if (prev.length) {
      const changed = questions.map((q, i) => q !== prev[i] ? i : -1).filter(i => i >= 0)
      if (changed.length === 1) target = changed[0]
      else if (questions.length === prev.length + 1) target = questions.findIndex(q => !prev.includes(q))
    }
    const restore = `<script>(()=>{if(SINGLE_PAGE){scrollTo(0,${scrollY});return}const s=document.getElementById('sl${target}');if(!s){scrollTo(0,${scrollY});return}document.querySelectorAll('.sl').forEach(e=>{e.style.display='none';e.classList.remove('active')});s.style.display='flex';s.classList.add('active');cur=${target};upUI()})()</script>`
    pvRef.current.srcdoc = html.replace(/<\/body>(?![\s\S]*<\/body>)/, (target == null && !scrollY ? '' : restore) + PREVIEW_EDIT_SCRIPT + '</body>')
  }, [title, questions, theme, settings, coverImgData, qImgData, bgImgData])

  // Edits made directly on the preview text flow back into the same state the left panel edits.
  useEffect(() => {
    function onPreviewEdit(event) {
      const d = event.data
      if (event.source !== pvRef.current?.contentWindow || d?.type !== 'PV_EDIT' || typeof d.value !== 'string') return
      pvSelfEdit.current = true
      if (d.field === 'title') return setTitle(d.value)
      if (d.field === 'startDesc') return setSettings(prev => ({ ...prev, startDesc: d.value }))
      const value = d.value.replace(/[\r\n]+/g, ' ')
      if (d.field === 'set') return ['startTag', 'startBtnText'].includes(d.key) ? setSettings(prev => ({ ...prev, [d.key]: value })) : undefined
      if (d.field === 'look') return setSettings(prev => ({ ...prev, look: { ...(prev.look || {}), [d.key]: value } }))
      if (d.field === 'point') return setSettings(prev => ({ ...prev, look: { ...(prev.look || {}), points: [0, 1, 2].map(i => i === d.i ? value : prev.look?.points?.[i] || '') } }))
      // A landing text edited in the preview goes back into its own line (and cell) of the line-based source.
      if (d.field === 'land') return setSettings(prev => {
        const lines = String(prev.look?.[d.key] || '').split('\n')
        const line = (lines[d.ln] || '').trim()
        if (d.c < 0) lines[d.ln] = (line[0] === '^' || line[0] === '!' ? line[0] + ' ' : '') + value
        else lines[d.ln] = Object.assign(line.split('|').map(cell => cell.trim()), { [d.c]: value.replace(/\|/g, '/') }).join(' | ')
        return { ...prev, look: { ...(prev.look || {}), [d.key]: lines.join('\n') } }
      })
      setQuestions(prev => prev.map((q, i) => {
        if (i !== d.q) return q
        if (d.field === 'label' || d.field === 'hint') return { ...q, [d.field]: d.value }
        if (d.field === 'option') return { ...q, options: q.options.map((o, oi) => oi === d.o ? d.value : o) }
        const optionMeta = q.options.map((_, oi) => ({ ...(q.optionMeta?.[oi] || {}) }))
        if (optionMeta[d.o]) optionMeta[d.o][d.field === 'optDesc' ? 'desc' : 'badge'] = d.value
        return { ...q, optionMeta }
      }))
    }
    window.addEventListener('message', onPreviewEdit)
    return () => window.removeEventListener('message', onPreviewEdit)
  }, [])

  useEffect(() => {
    clearTimeout(pvTimer.current)
    if (pvIdle.current != null) {
      if ('cancelIdleCallback' in window) window.cancelIdleCallback(pvIdle.current)
      else clearTimeout(pvIdle.current)
    }
    pvTimer.current = setTimeout(() => {
      pvIdle.current = 'requestIdleCallback' in window
        ? window.requestIdleCallback(updatePreview, { timeout: 800 })
        : setTimeout(updatePreview, 0)
    }, 120)
    return () => {
      clearTimeout(pvTimer.current)
      if (pvIdle.current != null) {
        if ('cancelIdleCallback' in window) window.cancelIdleCallback(pvIdle.current)
        else clearTimeout(pvIdle.current)
      }
    }
  }, [updatePreview])

  // 자동 저장 (3분마다)
  useEffect(() => {
    autoSaveTimer.current = setInterval(() => {
      if (title && questions.length > 0) handleSave(true)
    }, 180000)
    return () => clearInterval(autoSaveTimer.current)
  }, [title, questions, theme, settings, bgImgData, coverImgData, qImgData, currentFormId])

  function formSnapshot() {
    return { id: currentFormId, title, theme, questions, settings: { ...settings, bgImgData, coverImgData, qImgData } }
  }

  function applySavedImages(saved, snapshot) {
    // Preserve edits made while the upload/save request was in flight.
    setBgImgData(value => value === snapshot.settings.bgImgData ? saved.settings.bgImgData : value)
    setCoverImgData(value => value === snapshot.settings.coverImgData ? saved.settings.coverImgData : value)
    setQImgData(value => value === snapshot.settings.qImgData ? saved.settings.qImgData : value)
    setSettings(value => ({ ...value, bgImgData: null, coverImgData: null, qImgData: {} }))
    try { sessionStorage.setItem('form_' + saved.id, JSON.stringify(saved)) } catch {}
  }

  async function handleSave(silent = false) {
    if (!title.trim()) { if (!silent) showToast('폼 제목을 입력해주세요.', 'fail'); return }
    if (saveInFlight.current || pendingImages.current) return
    const snapshot = formSnapshot()
    const fingerprint = JSON.stringify(snapshot)
    if (silent && fingerprint === lastSaved.current) return
    saveInFlight.current = true
    setSaving(true)
    try {
      const saved = await saveForm(user.id, snapshot)
      setCurrentFormId(saved.id)
      applySavedImages(saved, snapshot)
      lastSaved.current = JSON.stringify({ ...snapshot, id: saved.id, settings: saved.settings })
      if (!silent) showToast('✅ 저장되었습니다!', 'ok')
      if (!formId) {
        navigate(`/builder/${saved.id}`, { replace: true })
        // 새 폼이면 시트 연동 모달 표시
        if (!silent) setTimeout(() => setShowSheetModal(true), 500)
      }
    } catch {
      if (!silent) showToast('저장 중 오류가 발생했습니다.', 'fail')
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }

  async function handleSheetConnect() {
    setSheetConnecting(true)
    try {
      const { data: { session } } = await sb.auth.getSession()
      const accessToken = session?.provider_token
      if (!accessToken) {
        showToast('구글 시트 권한이 필요해요. 로그아웃 후 다시 로그인해주세요.', 'fail')
        setShowSheetModal(false)
        return
      }
      const { sheetUrl, sheetId } = await createAndConnectSheet(currentFormId, title)
      await sb.from('forms').update({ sheet_id: sheetId, sheet_url: sheetUrl }).eq('id', currentFormId)
      showToast('✅ 구글 시트 연결 완료!', 'ok')
      window.open(sheetUrl, '_blank')
    } catch (err) {
      if (err.message !== 'popup_closed_by_user') showToast('시트 연결 실패: ' + err.message, 'fail')
    } finally {
      setSheetConnecting(false)
      setShowSheetModal(false)
    }
  }

  async function handlePublish() {
    if (!title.trim()) { showToast('폼 제목을 입력해주세요.', 'fail'); return }
    if (saveInFlight.current || pendingImages.current) return
    saveInFlight.current = true
    const snapshot = formSnapshot()
    setPublishing(true)
    try {
      const saved = await saveForm(user.id, snapshot)
      setCurrentFormId(saved.id)
      applySavedImages(saved, snapshot)
      lastSaved.current = JSON.stringify({ ...snapshot, id: saved.id, settings: saved.settings })
      const published = await publishForm(saved.id, snapshot.title)
      setCurrentSlug(published.slug)
      setIsPublished(true)
      setShowPublishModal(true)
    } catch {
      showToast('발행 중 오류가 발생했습니다.', 'fail')
    } finally {
      saveInFlight.current = false
      setPublishing(false)
    }
  }

  function addQ(type) {
    const q = {
      id: newQuestionId(questions), type, label: '', hint: '', placeholder: '', required: true, other: false,
      options: (type === 'multiple' || type === 'single') ? ['옵션 1', '옵션 2'] : type === 'quiz' ? ['옵션 1', '옵션 2', '옵션 3', '옵션 4'] : [],
      correctAnswer: type === 'quiz' ? 0 : undefined,
      explanation: type === 'quiz' ? '' : undefined,
      legalText: type === 'legal' ? '[개인정보 수집 및 이용 안내]\n\n수집 항목: 성명, 연락처\n수집 목적: 서비스 안내\n보유 기간: 30일' : '',
    }
    setQuestions(prev => [...prev, q])
    setTimeout(() => {
      document.querySelector(`[data-qid="${q.id}"] input`)?.focus()
    }, 100)
  }

  function updQ(id, key, val) { setQuestions(prev => prev.map(q => q.id === id ? { ...q, [key]: val } : q)) }
  function delQ(id) { setQuestions(prev => remapQuestionBranches(prev, prev.filter(q => q.id !== id))); setQImgData(prev => { const n = { ...prev }; delete n[id]; return n }) }
  function duplicateQ(question) {
    const copy = { ...structuredClone(question), id: newQuestionId(questions) }
    setQuestions(prev => {
      const index = prev.findIndex(q => q.id === question.id)
      if (index < 0) return prev
      const next = [...prev]
      next.splice(index + 1, 0, copy)
      return remapQuestionBranches(prev, next)
    })
    if (qImgData[question.id]) setQImgData(prev => ({ ...prev, [copy.id]: prev[question.id] }))
  }
  function moveQ(id, dir) {
    setQuestions(prev => {
      const arr = [...prev]; const i = arr.findIndex(q => q.id === id); const ni = i + dir
      if (i < 0 || ni < 0 || ni >= arr.length) return prev
      ;[arr[i], arr[ni]] = [arr[ni], arr[i]]; return remapQuestionBranches(prev, arr)
    })
  }
  function addOpt(id) { setQuestions(prev => prev.map(q => q.id === id ? { ...q, options: [...q.options, `옵션 ${q.options.length + 1}`] } : q)) }
  function updOpt(id, oi, val) { setQuestions(prev => prev.map(q => q.id === id ? { ...q, options: q.options.map((o, i) => i === oi ? val : o) } : q)) }
  function updOptMeta(id, oi, key, val) {
    setQuestions(prev => prev.map(q => {
      if (q.id !== id) return q
      const optionMeta = q.options.map((_, i) => ({ ...(q.optionMeta?.[i] || {}) }))
      optionMeta[oi][key] = val
      return { ...q, optionMeta }
    }))
  }
  function setLook(key, val) {
    setSettings(prev => {
      const look = { ...(prev.look || {}) }
      if (val == null || val === '') delete look[key]
      else look[key] = val
      return { ...prev, look }
    })
  }
  function delOpt(id, oi) { setQuestions(prev => prev.map(q => q.id === id ? removeQuestionOption(q, oi) : q)) }

  function onDrop(targetId) {
    if (dragSrc == null || dragSrc === targetId) return
    setQuestions(prev => {
      const arr = [...prev]; const fi = arr.findIndex(q => q.id === dragSrc); const ti = arr.findIndex(q => q.id === targetId)
      if (fi < 0 || ti < 0) return prev
      const [item] = arr.splice(fi, 1); arr.splice(ti, 0, item); return remapQuestionBranches(prev, arr)
    })
    setDragSrc(null)
  }

  async function handleImageUpload(e, presetKey, onReady) {
    const input = e.target
    const f = input.files?.[0]
    if (!f) return
    pendingImages.current++
    setUploadingImages(pendingImages.current)
    try {
      const result = await uploadFormImage(sb, user.id, f, presetKey)
      onReady(result.url)
      showToast(`이미지 저장 완료 (${formatBytes(result.originalBytes)} → ${formatBytes(result.optimizedBytes)})`, 'ok')
    } catch {
      showToast('이미지 저장에 실패했습니다. 20MB 이하 이미지로 다시 시도해주세요.', 'fail')
    } finally {
      pendingImages.current--
      setUploadingImages(pendingImages.current)
      input.value = ''
    }
  }
  function onCoverImg(e) { handleImageUpload(e, 'cover', setCoverImgData) }
  function onBgImg(e) { handleImageUpload(e, 'background', setBgImgData) }
  function onQImg(e, id) { handleImageUpload(e, 'question', dataUrl => setQImgData(prev => ({ ...prev, [id]: dataUrl }))) }
  function setSetting(key, val) { setSettings(prev => ({ ...prev, [key]: val })) }
  function showToast(msg, type) { setToast({ msg, type }); setTimeout(() => setToast(null), 3000) }
  const genHTML = () => generateFormHTML(title, questions, theme, settings, { coverImgData, qImgData, bgImgData })
  const exportHTML = () => generateFormHTML(title, questions, theme, {
    ...settings, standaloneFormId: isPublished ? currentFormId : ''
  }, { coverImgData, qImgData, bgImgData })
  const shareUrl = currentSlug ? `${window.location.origin}/f/${currentSlug}` : ''

  const isLight = appTheme === 'light'

  return (
    <div className={`${s.wrap} ${isLight ? s.wrapLight : ''}`}>

      {/* ── 상단바 ── */}
      <div className={s.topbar}>
        <div className={s.tbLeft}>
          <div className={s.tbLogo} onClick={() => navigate('/dashboard')}>
            <div className={s.tbMark}>✦</div>
            <span className={s.tbText}>폼 빌더</span>
          </div>
          <div className={s.titleWrap}>
            <textarea
              className={s.titleInp}
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="폼 제목 입력..."
              rows={1}
              onInput={e => { e.target.style.height='auto'; e.target.style.height=e.target.scrollHeight+'px' }}
            />
            <span className={s.titleEditHint}>✏️</span>
          </div>
        </div>
        <div className={s.tbRight}>
          {/* 다크/라이트 토글 */}
          <button className={s.themeToggle} onClick={toggleAppTheme} title="테마 전환">
            {isLight ? '🌙' : '☀️'}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate('/dashboard')}>← 나가기</button>
          <button className="btn btn-ghost btn-sm" onClick={() => { const w = window.open('','_blank'); w.document.write(genHTML()); w.document.close() }}>👁 미리보기</button>
          <button className="btn btn-ghost btn-sm" onClick={() => handleSave()} disabled={saving || publishing || uploadingImages > 0}>
            {saving ? '⏳' : '💾'} {uploadingImages ? '이미지 저장중' : saving ? '저장중' : '저장'}
          </button>
          <button className="btn btn-primary btn-sm" onClick={handlePublish} disabled={publishing || saving || uploadingImages > 0}>
            {publishing ? '⏳ 발행중...' : isPublished ? '🔄 재발행' : '🚀 저장 & 발행'}
          </button>
        </div>
      </div>

      <div className={s.workspace}>

        {/* ── 왼쪽 패널 ── */}
        <div className={s.lpanel}>
          <fieldset className={s.layoutPicker}>
            <legend>폼 형식</legend>
            <div className={s.layoutOptions}>
              {[['steps', '한 질문씩'], ['single', '한 페이지']].map(([value, label]) => (
                <label key={value} className={s.layoutOption}>
                  <input type="radio" name="form-layout" value={value} checked={(settings.layout || 'steps') === value} onChange={() => setSetting('layout', value)} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className={s.tabs}>
            {['질문', '디자인', '설정'].map((t, i) => (
              <button key={i} className={`${s.tab} ${activeTab === i ? s.tabOn : ''}`} onClick={() => setActiveTab(i)}>{t}</button>
            ))}
          </div>

          <div className={s.lbody}>
            {/* ── 탭 0: 질문 ── */}
            {activeTab === 0 && (
              <>
                <div className={s.lsec}>질문 추가</div>
                <div className={s.typeGrid}>
                  {Object.entries(TYPE_LABELS).map(([type, label]) => (
                    <button key={type} className={s.typeBtn} onClick={() => { addQ(type); setActiveTab(0) }}>
                      <span className={s.typeBtnIco}>{TYPE_ICONS[type]}</span>
                      <span className={s.typeBtnLabel}>{label}</span>
                    </button>
                  ))}
                </div>

                {questions.length > 0 && (
                  <>
                    <div className={s.lsep} />
                    <div className={s.lsec}>질문 목록 ({questions.length})</div>
                    <div className={s.qList}>
                      {questions.map((q, i) => (
                        <div key={q.id} className={s.qListItem}>
                          <span className={s.qListNum}>Q{i+1}</span>
                          <span className={s.qListLabel}>{q.label || '(제목 없음)'}</span>
                          <span className={s.qListType}>{TYPE_ICONS[q.type]}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}

            {/* ── 탭 1: 디자인 ── */}
            {activeTab === 1 && (
              <>
                <div className={s.subTabs}>
                  <button className={`${s.subTab} ${designTab===0?s.subTabOn:''}`} onClick={()=>setDesignTab(0)}>테마</button>
                  <button className={`${s.subTab} ${designTab===2?s.subTabOn:''}`} onClick={()=>setDesignTab(2)}>꾸미기</button>
                  <button className={`${s.subTab} ${designTab===1?s.subTabOn:''}`} onClick={()=>setDesignTab(1)}>글꼴</button>
                </div>

                {designTab === 0 && <>
                  <div className={s.lsec}>스타일</div>
                  <div className={s.conceptGrid}>
                    {CONCEPT_THEMES.map(ct => (
                      <div key={ct.id} className={`${s.conceptCard} ${resolveThemeId(settings.conceptTheme)===ct.id?s.conceptCardOn:''}`} onClick={()=>ct.id==='clean_landing' ? setSettings(prev => ({ ...prev, conceptTheme: ct.id, useStart: true, startTag: prev.startTag === '✦ Form' ? '무료 자료 신청' : prev.startTag, startBtnText: prev.startBtnText === '시작하기' ? '자료 받으러 가기' : prev.startBtnText, look: { ...(prev.look || {}), ...Object.fromEntries(Object.entries(LANDING_SAMPLE).filter(([k]) => !prev.look?.[k] || (Array.isArray(prev.look[k]) && !prev.look[k].some(Boolean)))) } })) : setSettings(prev => { const wasLanding = resolveThemeId(prev.conceptTheme) === 'clean_landing'; const look = { ...(prev.look || {}) }; if (wasLanding && look.ticker === LANDING_SAMPLE.ticker) delete look.ticker; return { ...prev, conceptTheme: ct.id, look, startTag: wasLanding && prev.startTag === '무료 자료 신청' ? '✦ Form' : prev.startTag, startBtnText: wasLanding && prev.startBtnText === '자료 받으러 가기' ? '시작하기' : prev.startBtnText } })} title={ct.desc}>
                        <span
                          className={`${s.conceptSwatch} ${s.cleanSwatch}`}
                          style={{ background: '#fff', border: '1px solid #9aa3af', boxShadow: 'none', ...ct.thumb }}
                          aria-hidden="true"
                        />
                        <div className={s.conceptCopy}>
                          <div className={s.conceptName}>{ct.name}</div>
                          <div className={s.conceptDesc}>{ct.desc}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className={s.lsep}/>
                  <div className={s.lsec}>색상</div>
                  <div className={s.seg} style={{ marginBottom: 10 }}>
                    {[['테마대로', null], ['밝게', ['#f4f5f7', '#ffffff']], ['은은하게', [mixHex(theme.c1, '#ffffff', .12), '#ffffff']], ['어둡게', ['#0f1115', '#191c23']]].map(([label, tone]) => (
                      <button key={label} type="button" className={`${s.segBtn} ${(settings.look?.tone || '테마대로') === label ? s.segBtnOn : ''}`}
                        onClick={() => setSettings(prev => { const look = { ...(prev.look || {}) }; if (tone) { look.bg = tone[0]; look.card = tone[1]; look.tone = label } else { delete look.bg; delete look.card; delete look.tone } return { ...prev, look } })}>{label}</button>
                    ))}
                  </div>
                  <div className={s.customColors}>
                    <div className={s.colorPreview} style={{background:`linear-gradient(90deg,${theme.c1},${theme.c2})`}} aria-hidden="true" />
                    <div className={s.colorPickerGrid}>
                      <label className={s.colorPickerField}>
                        <span>주 색상</span>
                        <div className={s.colorPickerControl}>
                          <input type="color" value={theme.c1} onChange={e=>setTheme({...theme,c1:e.target.value})} aria-label="주 색상 선택" />
                          <code>{theme.c1.toUpperCase()}</code>
                        </div>
                      </label>
                      <label className={s.colorPickerField}>
                        <span>보조 색상</span>
                        <div className={s.colorPickerControl}>
                          <input type="color" value={theme.c2} onChange={e=>setTheme({...theme,c2:e.target.value})} aria-label="보조 색상 선택" />
                          <code>{theme.c2.toUpperCase()}</code>
                        </div>
                      </label>
                    </div>
                  </div>
                  <div className={s.lsep}/>
                  <div className={s.lsec}>배경 이미지</div>
                  <div className={s.bgSection}>
                    {bgImgData
                      ? <div className={s.bgPreview}>
                          <img src={bgImgData} className={s.bgThumb} alt="" />
                          <button className={s.bgDel} onClick={() => setBgImgData(null)}>✕ 제거</button>
                        </div>
                      : <label className={s.bgUpload}>
                          🖼️ 배경 이미지 업로드
                          <input type="file" accept="image/*" style={{display:'none'}} onChange={onBgImg} />
                        </label>
                    }
                    {bgImgData && <>
                      <div className={s.sliderRow}>
                        <span>블러</span>
                        <input type="range" min="0" max="20" step="1" value={settings.bgBlur} onChange={e => setSetting('bgBlur', Number(e.target.value))} className={s.slider} />
                        <span>{settings.bgBlur}px</span>
                      </div>
                      <div className={s.sliderRow}>
                        <span>오버레이</span>
                        <input type="range" min="0" max="90" step="5" value={Math.round(settings.bgOverlay * 100)} onChange={e => setSetting('bgOverlay', Number(e.target.value) / 100)} className={s.slider} />
                        <span>{Math.round(settings.bgOverlay * 100)}%</span>
                      </div>
                      <div className={s.colorRow}>
                        <span>오버레이 색상</span>
                        <input type="color" value={settings.bgOverlayColor} onChange={e => setSetting('bgOverlayColor', e.target.value)} className={s.colorPick} />
                      </div>
                    </>}
                  </div>
                  <div className={s.lsep}/>
                  {!singlePage && <><div className={s.lsec}>애니메이션</div>
                  <div className={s.animGrid}>
                    {[
                      {i:0, label:'↑ 슬라이드', emoji:'⬆️'},
                      {i:1, label:'◎ 블러페이드', emoji:'🌫️'},
                      {i:2, label:'⟲ 플립X', emoji:'🔄'},
                      {i:3, label:'↔ 플립Y', emoji:'🃏'},
                      {i:4, label:'⊕ 줌인', emoji:'🔍'},
                      {i:5, label:'→ 슬라이드LR', emoji:'➡️'},
                      {i:6, label:'↗ 바운스', emoji:'🏀'},
                      {i:7, label:'↺ 회전줌', emoji:'🌀'},
                      {i:8, label:'⚡ 글리치', emoji:'⚡'},
                      {i:9, label:'▽ 언폴드', emoji:'📂'},
                    ].map(({i, label, emoji})=>(
                      <button key={i} className={`${s.animCard} ${settings.animType===i?s.animCardOn:''}`} onClick={()=>setSetting('animType',i)}>
                        <span className={s.animEmoji}>{emoji}</span>
                        <span className={s.animLabel}>{label}</span>
                      </button>
                    ))}
                  </div></>}
                </>}

                {designTab === 2 && (() => {
                  const look = settings.look || {}
                  const seg = (k, options) => (
                    <div className={s.seg}>
                      {options.map(([value, label]) => (
                        <button key={label} type="button" className={`${s.segBtn} ${(look[k] ?? null) === value ? s.segBtnOn : ''}`} onClick={() => setLook(k, value)}>{label}</button>
                      ))}
                    </div>
                  )
                  const color = (k, label) => (
                    <div className={s.colorRow}>
                      <span>{label}</span>
                      <span className={s.lookColor}>
                        {look[k] && <button type="button" className={s.lookReset} onClick={() => setLook(k, null)}>테마대로</button>}
                        <input type="color" value={look[k] || '#ffffff'} onChange={e => setLook(k, e.target.value)} className={s.colorPick} aria-label={label} />
                      </span>
                    </div>
                  )
                  const onOff = [[null,'테마대로'],[true,'보이기'],[false,'숨기기']]
                  return <>
                    <div className={s.lookPreset}>
                      <button type="button" className={s.lookPresetBtn} onClick={() => setSettings(prev => ({ ...prev, look: { ...(prev.look || {}), ...FRIENDLY_LOOK } }))}>포근한 신청서 모양으로 채우기</button>
                      <button type="button" className={s.lookReset} onClick={() => setSettings(prev => ({ ...prev, look: {} }))}>전부 테마대로 되돌리기</button>
                    </div>
                    <div className={s.lsec}>상단</div>
                    <SetRow label="상단 제목 줄" light={isLight}>{seg('header', onOff)}</SetRow>
                    {look.header && <SetRow label="제목 아래 한 줄" light={isLight}>
                      <input className={s.inp} value={look.headerSub || ''} onChange={e => setLook('headerSub', e.target.value)} placeholder="예: 원하시는 자료를 무료로 받아보세요" />
                    </SetRow>}
                    {!singlePage && <>
                      <SetRow label="진행 표시" light={isLight}>{seg('steps', [[null,'테마대로'],['dots','번호'],['bar','막대'],['none','없음']])}</SetRow>
                      <SetRow label="STEP 배지" light={isLight}>{seg('stepLabel', onOff)}</SetRow>
                      <div className={s.lsep}/>
                      <div className={s.lsec}>시작 화면</div>
                      <SetRow label="흐르는 띠 문구" light={isLight}>
                        <input className={s.inp} value={look.ticker || ''} onChange={e => setLook('ticker', e.target.value)} placeholder="예: 선착순 마감 임박" />
                      </SetRow>
                      <SetRow label="요약 세 칸" light={isLight}>
                        <div style={{ display:'flex', gap:6 }}>
                          {[0, 1, 2].map(i => <input key={i} className={s.inp} style={{ flex:1, minWidth:0 }} value={look.points?.[i] || ''} placeholder={['하루 1시간','출퇴근 없음','1:1 배정'][i]}
                            onChange={e => setLook('points', [0, 1, 2].map(j => j === i ? e.target.value : look.points?.[j] || ''))} />)}
                        </div>
                      </SetRow>
                      <SetRow label="버튼 아래 작은 글씨" light={isLight}>
                        <textarea className={s.inp} rows={2} value={look.footnote || ''} onChange={e => setLook('footnote', e.target.value)} placeholder="예: *소요시간은 개인차가 있을 수 있음" />
                      </SetRow>
                      {resolveThemeId(settings.conceptTheme) === 'clean_landing' && <><div className={s.lsep}/>
                      <div className={s.lsec}>랜딩 구역 (시작 화면 아래로 이어짐)</div>
                      {[['landStats','숫자 칸','*강조* 들어간 제목\n30초 | 신청 시간\n0원 | 비용'],
                        ['landReviews','후기 (실제로 받은 것만)','이름 | 부제 | 후기 내용 | 5\n*후기 아래 각주'],
                        ['landCards','아이콘 카드 + 버튼','^작은 윗줄\n제목\n시계 | 신청 30초\n선물 | 비용 무료\n! 강조 문구\n*각주'],
                        ['landChecks','체크 목록','이런 분께 드려요\n제목 | 설명'],
                        ['landFaq','자주 묻는 질문','자주 묻는 질문\n질문 | 답'],
                        ['landEnd','어두운 마무리 + 버튼','^작은 윗줄\n지금 바로\n자료를 받아 보세요\n! 강조 문구'],
                        ['landFooter','맨 아래 회사 정보','상호명\n주소 · 사업자등록번호 · 대표번호']].map(([k, label, hint]) => <SetRow key={k} label={label} light={isLight}>
                        <textarea className={s.inp} rows={4} value={look[k] || ''} onChange={e => setLook(k, e.target.value)} placeholder={hint} />
                      </SetRow>)}
                      <div style={{ fontSize:12, opacity:.65, lineHeight:1.7 }}>글자는 오른쪽 미리보기에서 바로 눌러 고치면 됩니다. 줄을 더하거나 뺄 때만 여기서 고치세요. 「왼쪽 | 오른쪽」은 항목, 「^」 작은 윗줄, 「!」 강조 문구, 「*」 각주, 나머지는 제목이고 제목 안의 *글자*는 강조색입니다. 아이콘 이름: 시계·집·사람·책·선물·돈·전화·별·체크.</div></>}
                    </>}
                    <div className={s.lsep}/>
                    <div className={s.lsec}>색</div>
                    {color('bg', '바탕색')}
                    {color('card', '카드색')}
                    {color('titleColor', '제목색')}
                    <div className={s.lsep}/>
                    <div className={s.lsec}>정렬</div>
                    <SetRow label="제목·설명" light={isLight}>{seg('textAlign', [[null,'테마대로'],['left','왼쪽'],['center','가운데'],['right','오른쪽']])}</SetRow>
                    <SetRow label="선택지 글자" light={isLight}>{seg('optAlign', [[null,'테마대로'],['left','왼쪽'],['center','가운데'],['right','오른쪽']])}</SetRow>
                    <SetRow label="버튼" light={isLight}>{seg('btnAlign', [[null,'테마대로'],['left','왼쪽'],['center','가운데'],['right','오른쪽']])}</SetRow>
                    <div className={s.lsep}/>
                    <div className={s.lsec}>모양</div>
                    <div className={s.sliderRow}>
                      <span>모서리</span>
                      <input type="range" min="0" max="40" step="2" value={look.radius ?? 20} onChange={e => setLook('radius', Number(e.target.value))} className={s.slider} />
                      <span>{look.radius == null ? '테마' : look.radius + 'px'}</span>
                    </div>
                    <SetRow label="카드 윗선" light={isLight}>{seg('topBar', onOff)}</SetRow>
                    <SetRow label="버튼 모양" light={isLight}>{seg('btnShape', [[null,'테마대로'],['square','각지게'],['round','둥글게'],['pill','알약']])}</SetRow>
                    <SetRow label="버튼 너비" light={isLight}>{seg('btnWide', [[null,'테마대로'],[true,'넓게'],[false,'좁게']])}</SetRow>
                    <SetRow label="글자·칸 크기" light={isLight}>{seg('size', [[null,'테마대로'],['lg','크게']])}</SetRow>
                    {!singlePage && <SetRow label="카드 위치" light={isLight}>{seg('align', [[null,'테마대로'],['top','위쪽'],['center','가운데']])}</SetRow>}
                  </>
                })()}

                {designTab === 1 && <>
                  <div className={s.lsec}>폰트 선택</div>
                  <div className={s.fontGrid}>
                    {FONTS.map(f=>(
                      <div key={f.value} className={`${s.fontCard} ${settings.fontFamily===f.value?s.fontCardOn:''}`} onClick={()=>setSetting('fontFamily',f.value)}>
                        <span style={{fontFamily:f.value,fontSize:20}}>{f.preview||'가나다'}</span>
                        <span>{f.label}</span>
                      </div>
                    ))}
                  </div>
                </>}
              </>
            )}

            {/* ── 탭 2: 설정 ── */}
            {activeTab === 2 && (
              <>
                <div className={s.lsec}>{singlePage ? '폼 소개' : '시작 화면'}</div>
                {!singlePage && <ToggleRow label="시작 화면 사용" val={settings.useStart} onChange={v => setSetting('useStart', v)} light={isLight} />}
                {(singlePage || settings.useStart) && (
                  <>
                    {!singlePage && <SetRow label="태그 텍스트" light={isLight}>
                      <input className={s.inp} value={settings.startTag} onChange={e => setSetting('startTag', e.target.value)} placeholder="✦ Form" />
                    </SetRow>}
                    <SetRow label="소개 설명" light={isLight}>
                      <input className={s.inp} value={settings.startDesc} onChange={e => setSetting('startDesc', e.target.value)} placeholder="폼 소개..." />
                    </SetRow>
                    {!singlePage && <SetRow label="시작 버튼 텍스트" light={isLight}>
                      <input className={s.inp} value={settings.startBtnText} onChange={e => setSetting('startBtnText', e.target.value)} placeholder="시작하기" />
                    </SetRow>}
                  </>
                )}

                <div className={s.lsep}/>
                <div className={s.lsec}>폼 동작</div>
                {!singlePage && <ToggleRow label="이전 버튼" val={settings.allowBack} onChange={v => setSetting('allowBack', v)} light={isLight} />}
                {!singlePage && <ToggleRow label="자동 다음" val={settings.autoNext} onChange={v => setSetting('autoNext', v)} light={isLight} />}
                {singlePage && <SetRow label="제출 버튼 텍스트" light={isLight}>
                  <input className={s.inp} value={settings.submitBtnText || ''} onChange={e => setSetting('submitBtnText', e.target.value)} placeholder="제출하기" />
                </SetRow>}
                <ToggleRow label="Confetti 효과" val={settings.useConfetti} onChange={v => setSetting('useConfetti', v)} light={isLight} />
                {!singlePage && <ToggleRow label="키보드 단축키" val={settings.useKb} onChange={v => setSetting('useKb', v)} light={isLight} />}
                <div className={s.lsep}/>
                <div className={s.lsec}>완료 화면</div>
                <SetRow label="완료 제목" light={isLight}>
                  <input className={s.inp} value={settings.doneTitle} onChange={e => setSetting('doneTitle', e.target.value)} placeholder="제출 완료!" />
                </SetRow>
                <SetRow label="완료 설명" light={isLight}>
                  <input className={s.inp} value={settings.doneDesc} onChange={e => setSetting('doneDesc', e.target.value)} placeholder="감사합니다" />
                </SetRow>
                <SetRow label="CTA 버튼" light={isLight}>
                  <input className={s.inp} value={settings.doneCta} onChange={e => setSetting('doneCta', e.target.value)} placeholder="버튼 텍스트" />
                </SetRow>
                <SetRow label="CTA URL" light={isLight}>
                  <input className={s.inp} value={settings.doneUrl} onChange={e => setSetting('doneUrl', e.target.value)} placeholder="https://" />
                </SetRow>
                <div className={s.lsep}/>
                <div className={s.lsec}>구글 시트 연동</div>
                <SetRow label="📊 구글 시트 백업 URL" light={isLight}>
                  <input className={s.inp} value={settings.scriptUrl} onChange={e => setSetting('scriptUrl', e.target.value)} placeholder="https://script.google.com/macros/s/.../exec" />
                  <div style={{fontSize:10,color:isLight?'#6b7280':'#7a788f',marginTop:3,lineHeight:1.5}}>Apps Script 웹앱 URL 입력 시 제출마다 구글 시트에 자동 백업됩니다</div>
                </SetRow>
                <div className={s.lsep}/>
                <button className="btn btn-ghost btn-sm" style={{width:'100%', marginTop:4}} onClick={() => setShowExport(true)}>📥 HTML 내보내기</button>
              </>
            )}
          </div>
        </div>

        {/* ── 에디터 영역 ── */}
        <div className={s.editor}>
          <div className={s.editorInner}>

            {/* 시작화면 카드 */}
            {(singlePage || settings.useStart) && (
              <div className={s.startCard}>
                {coverImgData
                  ? <div className={s.startCoverWrap}>
                      <label className={s.startCoverChange}>
                        <img src={coverImgData} className={s.startCoverImg} alt="" />
                        <span className={s.startCoverOverlay}>📷 표지 변경</span>
                        <input type="file" accept="image/*" style={{display:'none'}} onChange={onCoverImg}/>
                      </label>
                      <button className={s.startCoverDel} onClick={() => setCoverImgData(null)}>✕ 제거</button>
                    </div>
                  : <label className={s.startCoverPlaceholder}>📷 표지 이미지 업로드<input type="file" accept="image/*" style={{display:'none'}} onChange={onCoverImg}/></label>
                }
                <div className={s.startBody}>
                  {!singlePage && <input className={s.startTagEdit} value={settings.startTag} onChange={e => setSetting('startTag', e.target.value)} placeholder="✦ Form" />}
                  <textarea
                    className={s.startTitleEdit}
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder="폼 제목"
                    rows={1}
                    onInput={e => { e.target.style.height='auto'; e.target.style.height=e.target.scrollHeight+'px' }}
                  />
                  <textarea
                    className={s.startDescEdit}
                    value={settings.startDesc}
                    onChange={e => setSetting('startDesc', e.target.value)}
                    placeholder="소개 문구 입력"
                    rows={1}
                    onInput={e => { e.target.style.height='auto'; e.target.style.height=e.target.scrollHeight+'px' }}
                  />
                  {!singlePage && <div className={s.startBtnWrap}>
                    <input className={s.startBtnEdit} value={settings.startBtnText} onChange={e => setSetting('startBtnText', e.target.value)} placeholder="시작하기" />
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                  </div>}
                </div>
              </div>
            )}

            {questions.length === 0 && (
              <div className={s.empty}>
                <div className={s.emptyIco}>✦</div>
                <p>왼쪽 <strong>질문</strong> 탭에서 타입을 클릭해 추가하세요.</p>
                <div className={s.quickAdd}>
                  {Object.entries(TYPE_LABELS).map(([type, label]) => (
                    <button key={type} className={s.quickAddBtn} onClick={() => addQ(type)}>{TYPE_ICONS[type]} {label}</button>
                  ))}
                </div>
              </div>
            )}

            {questions.map((q, idx) => (
              <div key={q.id} data-qid={q.id} className={`${s.qcard} ${dragSrc === q.id ? s.dragging : ''}`}
                draggable onDragStart={() => setDragSrc(q.id)} onDragEnd={() => setDragSrc(null)}
                onDragOver={e => e.preventDefault()} onDrop={() => onDrop(q.id)}
              >
                {qImgData[q.id] && (
                  <div className={s.qImgWrap}>
                    <img src={qImgData[q.id]} className={s.qImgEl} alt="" />
                    <button className={s.qImgDel} onClick={() => setQImgData(prev => { const n={...prev}; delete n[q.id]; return n })}>✕</button>
                  </div>
                )}

                <div className={s.qTop}>
                  <div className={s.dragH} title="드래그해서 순서 변경">⠿</div>
                  <span className={s.qBadge}>Q{idx + 1}</span>
                  <span className={s.qTag}>{TYPE_ICONS[q.type]} {TYPE_LABELS[q.type]}</span>
                  <div className={s.qActs}>
                    {idx > 0 && <button className={s.ib} onClick={() => moveQ(q.id, -1)} title="위로">↑</button>}
                    {idx < questions.length - 1 && <button className={s.ib} onClick={() => moveQ(q.id, 1)} title="아래로">↓</button>}
                    <button className={`${s.ib} ${s.ibDup}`} onClick={() => duplicateQ(q)} title="복제">⧉</button>
                    <button className={`${s.ib} ${s.ibDel}`} onClick={() => delQ(q.id)} title="삭제">✕</button>
                  </div>
                </div>

                <input className={s.qLabelInp} value={q.label} placeholder="질문을 입력하세요..." onChange={e => updQ(q.id, 'label', e.target.value)} />
                <input className={s.qHintInp} value={q.hint} placeholder="설명 추가 (선택)" onChange={e => updQ(q.id, 'hint', e.target.value)} />
                {(q.type === 'short' || q.type === 'long') && <input className={s.qHintInp} value={q.placeholder || ''} aria-label="답변 입력 예시" placeholder="입력 예시 (선택)" onChange={e => updQ(q.id, 'placeholder', e.target.value)} />}

                <div className={s.qPrev}>
                  {q.type === 'short' && <div className={s.fk}>{q.placeholder || '답변을 입력하세요...'}</div>}
                  {q.type === 'long' && <div className={s.fk} style={{minHeight:64,lineHeight:'1.6',overflowWrap:'anywhere'}}>{q.placeholder || '답변을 입력하세요...'}</div>}
                  {q.type === 'phone' && <div className={s.fk}>🇰🇷 +82 &nbsp; 010-0000-0000</div>}
                  {q.type === 'email' && <div className={s.fk}>example@email.com</div>}
                  {(q.type === 'multiple' || q.type === 'single') && (
                    <div className={s.optsList}>
                      {q.options.map((opt, oi) => (
                        <div key={oi} className={s.optRow}>
                          <div className={`${s.optCb} ${q.type === 'single' ? s.optCbRound : ''}`} />
                          <input className={s.optInp} value={opt} placeholder={`옵션 ${oi + 1}`} onChange={e => updOpt(q.id, oi, e.target.value)} />
                          <button className={s.optDel} onClick={() => delOpt(q.id, oi)}>✕</button>
                          {q.optionDetail && <div className={s.optMeta}>
                            <input className={s.optInp} value={q.optionMeta?.[oi]?.desc || ''} placeholder="설명 한 줄 (선택)" onChange={e => updOptMeta(q.id, oi, 'desc', e.target.value)} />
                            <div className={s.badgePick}>
                              {['HOT!', 'NEW', 'EVENT!', '추천', 'FREE'].map(badge => (
                                <button key={badge} type="button" className={`${s.badgeChip} ${q.optionMeta?.[oi]?.badge === badge ? s.badgeChipOn : ''}`} onClick={() => updOptMeta(q.id, oi, 'badge', q.optionMeta?.[oi]?.badge === badge ? '' : badge)}>{badge}</button>
                              ))}
                              <input className={s.optInp} value={q.optionMeta?.[oi]?.badge || ''} placeholder="직접 입력" maxLength={8} onChange={e => updOptMeta(q.id, oi, 'badge', e.target.value)} />
                            </div>
                          </div>}
                        </div>
                      ))}
                      {q.other && (
                        <div className={s.optRow}>
                          <div className={`${s.optCb} ${q.type === 'single' ? s.optCbRound : ''}`} />
                          <div className={s.fk} style={{flex:1,padding:'6px 10px',fontSize:13}}>기타...</div>
                        </div>
                      )}
                      <button className={s.addOptBtn} onClick={() => addOpt(q.id)}>+ 옵션 추가</button>
                      <ToggleInline label="선택지 설명·배지 (HOT·추천 등)" val={!!q.optionDetail} onChange={v => updQ(q.id, 'optionDetail', v)} light={isLight} />
                    </div>
                  )}
                  {q.type === 'legal' && (
                    <>
                      <textarea className={s.legalTa} value={q.legalText} placeholder="동의 내용 입력..." onChange={e => updQ(q.id, 'legalText', e.target.value)} />
                      <div className={s.fk} style={{fontSize:12,display:'flex',alignItems:'center',gap:8}}>
                        <div style={{width:15,height:15,borderRadius:4,border:`1.5px solid ${isLight?'rgba(0,0,0,.2)':'rgba(255,255,255,.15)'}`,flexShrink:0}}></div>
                        위 내용에 동의합니다.
                      </div>
                    </>
                  )}
                  {q.type === 'quiz' && (
                    <div className={s.optsList}>
                      <div style={{fontSize:11,color:isLight?'#374151':'#9997ab',marginBottom:6,fontWeight:600}}>🧩 보기 — 초록 버튼으로 정답 지정</div>
                      {q.options.map((opt, oi) => (
                        <div key={oi} className={s.optRow}>
                          <button
                            title="정답으로 설정"
                            onClick={() => updQ(q.id, 'correctAnswer', oi)}
                            style={{
                              width:20, height:20, borderRadius:'50%', flexShrink:0, cursor:'pointer',
                              border: q.correctAnswer === oi ? '2px solid #22c55e' : `2px solid ${isLight?'rgba(0,0,0,.2)':'rgba(255,255,255,.2)'}`,
                              background: q.correctAnswer === oi ? '#22c55e' : 'transparent',
                              fontSize:10, color:'#fff', display:'flex', alignItems:'center', justifyContent:'center',
                              transition:'all .15s'
                            }}
                          >{q.correctAnswer === oi ? '✓' : ''}</button>
                          <input className={s.optInp} value={opt} placeholder={`보기 ${oi + 1}`} onChange={e => updOpt(q.id, oi, e.target.value)} />
                          <button className={s.optDel} onClick={() => delOpt(q.id, oi)}>✕</button>
                        </div>
                      ))}
                      <button className={s.addOptBtn} onClick={() => addOpt(q.id)}>+ 보기 추가</button>
                      <div style={{marginTop:10, paddingTop:8, borderTop:`1px solid ${isLight?'rgba(0,0,0,.07)':'rgba(255,255,255,.07)'}`}}>
                        <div style={{fontSize:11,color:isLight?'#374151':'#9997ab',marginBottom:4,fontWeight:500}}>💬 정답 해설 (선택)</div>
                        <input className={s.inp} value={q.explanation||''} placeholder="정답 해설 입력..." onChange={e => updQ(q.id, 'explanation', e.target.value)} />
                      </div>
                    </div>
                  )}
                </div>

                {/* ── 조건 분기 UI (single / quiz 타입) ── */}
                {(q.type === 'single' || q.type === 'quiz') && q.options.length > 0 && (
                  <div className={s.branchSection}>
                    <div className={s.branchTitle}>
                      <span>🔀 조건 분기</span>
                      <span style={{fontSize:10, fontWeight:400, opacity:.6}}>선택지별로 이동할 질문 지정</span>
                    </div>
                    {q.options.map((opt, oi) => {
                      const br = q.branches?.find(b => b.optionIdx === oi)
                      return (
                        <div key={oi} className={s.branchRow}>
                          <div className={s.branchOptLabel} title={opt}>{opt || `보기 ${oi+1}`}</div>
                          <span className={s.branchArrow}>→</span>
                          <select
                            className={s.branchSelect}
                            value={br?.targetIdx ?? ''}
                            onChange={e => {
                              const val = e.target.value
                              setQuestions(prev => prev.map(pq => {
                                if (pq.id !== q.id) return pq
                                const branches = (pq.branches || []).filter(b => b.optionIdx !== oi)
                                if (val !== '') branches.push({ optionIdx: oi, targetIdx: val === 'done' ? 'done' : parseInt(val) })
                                return { ...pq, branches }
                              }))
                            }}
                          >
                            <option value="">다음 질문 (순서대로)</option>
                            {questions.map((tq, ti) => ti !== idx && (
                              <option key={ti} value={ti}>Q{ti+1}. {tq.label || '(제목 없음)'}</option>
                            ))}
                            <option value="done">🏁 완료 화면으로 이동</option>
                          </select>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className={s.qFoot}>
                  <ToggleInline label="필수" val={q.required} onChange={v => updQ(q.id, 'required', v)} light={isLight} />
                  {(q.type === 'multiple' || q.type === 'single') && (
                    <ToggleInline label="기타 입력" val={q.other} onChange={v => updQ(q.id, 'other', v)} light={isLight} />
                  )}
                  <label className={s.qImgAdd}>🖼️ 이미지<input type="file" accept="image/*" style={{display:'none'}} onChange={e => onQImg(e, q.id)} /></label>
                </div>
              </div>
            ))}

            {questions.length > 0 && (
              <div className={s.addCardRow}>
                {Object.entries(TYPE_LABELS).map(([type, label]) => (
                  <button key={type} className={s.addTypeBtn} onClick={() => addQ(type)}>{TYPE_ICONS[type]} {label}</button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ── 미리보기 패널 ── */}
        <div className={s.rpanel}>
          <div className={s.rpHead} title="미리보기의 글자를 눌러 바로 고칠 수 있어요">
            <span className={s.rpTitle}>미리보기</span>
            <div className={s.pvModeToggle}>
              <button className={`${s.pvModeBtn} ${pvMode==='mobile'?s.pvModeBtnOn:''}`} onClick={()=>setPvMode('mobile')}>📱</button>
              <button className={`${s.pvModeBtn} ${pvMode==='desktop'?s.pvModeBtnOn:''}`} onClick={()=>setPvMode('desktop')}>🖥️</button>
            </div>
            <button className={s.pvOpenBtn} onClick={() => { const w = window.open('','_blank'); w.document.write(genHTML()); w.document.close() }} title="새 탭에서 열기">↗</button>
          </div>
          <div className={s.pvWrap}>
            <div className={`${s.pvFrame} ${pvMode==='mobile'?s.pvFrameMobile:s.pvFrameDesktop}`}>
              <iframe ref={pvRef} className={s.pvIframe} sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" title="미리보기" />
            </div>
          </div>
        </div>
      </div>

      {/* ── 발행 완료 모달 ── */}
      {showPublishModal && (
        <div className={s.modalBg} onClick={() => setShowPublishModal(false)}>
          <div className={s.modal} onClick={e => e.stopPropagation()}>
            <div className={s.modalIco}>🎉</div>
            <h3>발행 완료!</h3>
            <p>폼이 공개되었어요. 아래 링크로 공유하세요!</p>
            <div className={s.shareBox}>
              <input className={s.shareInp} value={shareUrl} readOnly />
              <button className="btn btn-primary btn-sm" onClick={() => { navigator.clipboard.writeText(shareUrl); showToast('✅ 링크 복사!', 'ok') }}>복사</button>
            </div>
            <div className={s.mFoot}>
              <button className="btn btn-ghost" onClick={() => setShowPublishModal(false)}>닫기</button>
              <button className="btn btn-ghost" onClick={() => window.open(shareUrl, '_blank')}>🔗 링크 열기</button>
              <button className="btn btn-primary" onClick={() => { navigate(`/responses/${currentFormId}`) }}>📊 응답 보기</button>
            </div>
          </div>
        </div>
      )}

      {/* ── 구글 시트 연동 모달 ── */}
      {showSheetModal && (
        <div className={s.modalBg} onClick={() => setShowSheetModal(false)}>
          <div className={s.modal} onClick={e => e.stopPropagation()}>
            <div className={s.modalIco}>📗</div>
            <h3>구글 시트 연동하시겠어요?</h3>
            <p>지금 연결하면 응답이 제출될 때마다<br/>구글 시트에 자동으로 저장돼요!</p>
            <div className={s.sheetModalBenefits}>
              <div className={s.sheetBenefit}>✅ 응답 자동 저장</div>
              <div className={s.sheetBenefit}>✅ 실시간 데이터 확인</div>
              <div className={s.sheetBenefit}>✅ 시트 공유 가능</div>
            </div>
            <div className={s.mFoot}>
              <button className="btn btn-ghost" onClick={() => setShowSheetModal(false)}>나중에</button>
              <button className="btn btn-primary" onClick={handleSheetConnect} disabled={sheetConnecting}>
                {sheetConnecting ? '⏳ 연결 중...' : '📗 구글 시트 연결하기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── HTML 내보내기 모달 ── */}
      {showExport && (
        <div className={s.modalBg} onClick={() => setShowExport(false)}>
          <div className={s.modal} onClick={e => e.stopPropagation()}>
            <h3>📥 HTML 내보내기</h3>
            <p>코드를 복사하거나 파일로 다운로드하세요.</p>
            <pre className={s.codeBox}>{exportHTML().slice(0, 500)}...</pre>
            <div className={s.mFoot}>
              <button className="btn btn-ghost" onClick={() => setShowExport(false)}>닫기</button>
              <button className="btn btn-ghost" onClick={() => { navigator.clipboard.writeText(exportHTML()); showToast('✅ 복사!', 'ok') }}>코드 복사</button>
              <button className="btn btn-primary" onClick={() => { const a = document.createElement('a'); a.href = 'data:text/html;charset=utf-8,' + encodeURIComponent(exportHTML()); a.download = (title||'form') + '.html'; a.click() }}>⬇ 다운로드</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast-wrap show ${toast.type}`}>{toast.msg}</div>}
    </div>
  )
}

function ToggleRow({ label, val, onChange, light }) {
  const muted = light ? '#6b7280' : '#9997ab'
  const bg = val ? 'var(--action)' : (light ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.1)')
  return (
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'5px 2px'}}>
      <span style={{fontSize:12,color:muted}}>{label}</span>
      <button onClick={() => onChange(!val)} style={{position:'relative',width:28,height:16,background:bg,borderRadius:99,border:'none',cursor:'pointer',transition:'background .2s',flexShrink:0}}>
        <div style={{position:'absolute',top:2.5,left:val?12:2.5,width:11,height:11,background:'#fff',borderRadius:'50%',transition:'left .2s',boxShadow:'0 1px 3px rgba(0,0,0,.3)'}} />
      </button>
    </div>
  )
}

function ToggleInline({ label, val, onChange, light }) {
  const bg = val ? 'var(--action)' : (light ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.1)')
  const color = light ? '#6b7280' : '#7a788f'
  return (
    <div style={{display:'flex',alignItems:'center',gap:6,cursor:'pointer'}} onClick={() => onChange(!val)}>
      <button style={{position:'relative',width:24,height:14,background:bg,borderRadius:99,border:'none',cursor:'pointer',transition:'background .2s',flexShrink:0}}>
        <div style={{position:'absolute',top:1.5,left:val?10:1.5,width:11,height:11,background:'#fff',borderRadius:'50%',transition:'left .2s'}} />
      </button>
      <span style={{fontSize:11,color,fontWeight:300}}>{label}</span>
    </div>
  )
}

function SetRow({ label, children, light }) {
  const color = light ? '#6b7280' : '#7a788f'
  return (
    <div style={{display:'flex',flexDirection:'column',gap:4,padding:'3px 0'}}>
      <span style={{fontSize:11,color,fontWeight:500}}>{label}</span>
      {children}
    </div>
  )
}
