// Explicit response contracts. Never spread database rows or arbitrary settings into a response.
const scalars = (source, keys) => Object.fromEntries(keys.split(' ')
  .filter(key => Object.hasOwn(source ?? {}, key) && (source[key] === null || ['string', 'number', 'boolean'].includes(typeof source[key])))
  .map(key => [key, source[key]]))
const list = value => Array.isArray(value) ? value : []
const strings = value => list(value).filter(item => typeof item === 'string')
const styles = (group, keys, project) => {
  if (!group || typeof group !== 'object' || Array.isArray(group)) return null
  const names = keys ? keys.split(' ') : Object.keys(group)
  return Object.fromEntries(names.filter(key => Object.hasOwn(group, key)).map(key => [key, project(group[key])]))
}

export function publicLookup(url) {
  const params = new URL(url).searchParams
  const kind = params.get('kind')
  const slug = params.get('slug')
  if (params.size !== 2 || !['builder', 'channel', 'maker', 'site'].includes(kind)) return null
  if (!slug || !/^[\p{L}\p{N}_-]{1,160}$/u.test(slug)) return null
  return { kind, slug }
}

function question(q) {
  const out = scalars(q, 'id label hint placeholder legalText type required other optionDetail')
  if (Array.isArray(q.options)) out.options = strings(q.options)
  if (q.optionDetail) out.optionMeta = list(q.optionMeta).map(m => scalars(m, 'desc badge'))
  if (q.type === 'quiz') Object.assign(out, scalars(q, 'correctAnswer explanation'))
  if (Array.isArray(q.branches)) out.branches = q.branches.map(b => scalars(b, 'optionIdx targetIdx'))
  return out
}

export function publicBuilder(row, channel = false) {
  const questions = list(row.questions).map(question)
  const source = row.settings ?? {}
  if (channel) return { ...scalars(row, 'id title cover_url'), questions, ...scalars(source, 'startDesc') }
  const settings = scalars(source, 'allowBack animType autoNext bgBlur bgImgData bgOverlay bgOverlayColor conceptTheme coverImgData doneCta doneDesc doneTitle doneUrl donePdfUrl fontFamily layout loadingDelay loadingText startBtnText startDesc startTag submitBtnText useConfetti useKb useLoading useStart')
  if (source.look) {
    settings.look = scalars(source.look, 'bg card titleColor header headerSub steps stepLabel topBar align radius textAlign optAlign btnAlign btnShape btnWide size ticker footnote landStats landReviews landCards landChecks landFaq landEnd landFooter')
    if (source.look.points) settings.look.points = strings(source.look.points).slice(0, 3)
  }
  if (source.qImgData) {
    const ids = new Set(questions.map(q => String(q.id)))
    settings.qImgData = Object.fromEntries(Object.entries(source.qImgData).filter(([id, image]) => ids.has(id) && typeof image === 'string'))
  }
  return { ...scalars(row, 'id title theme_c1 theme_c2 cover_url background_url'), questions, settings }
}

const typography = 'titleSize questionSize bodySize titleWeight questionWeight bodyWeight titleLineHeight questionLineHeight bodyLineHeight titleTracking questionTracking bodyTracking textAlign'
function textStyle(style) {
  if (!style) return null
  const result = scalars(style, 'font size width offsetX offsetY align color colorText textEffect effectColor effectStrength effectBlur effectDistance')
  if (style.colorRanges) result.colorRanges = list(style.colorRanges).map(range => scalars(range, 'start end color'))
  return result
}

function field(f) {
  return {
    ...scalars(f, 'id type label description placeholder required scale consentText consentKind consentPurpose consentItems consentRetention consentRefusal consentLinkLabel consentLinkUrl'),
    options: strings(f.options),
    directStyles: styles(f.directStyles, 'question body questionMobile bodyMobile', textStyle),
  }
}

export function publicMaker(row) {
  const theme = row.theme ?? {}
  return {
    ...scalars(row, 'slug title description'),
    pages: list(row.pages).map(page => ({
      ...scalars(page, 'id title description'),
      typography: page.typography ? scalars(page.typography, typography) : null,
      fields: list(page.fields).map(field),
    })),
    settings: scalars(row.settings, 'answerPlaceholder completeStatusLabel consentLabel coverKicker nextLabel pageLabel previousLabel requiredLabel restartLabel selectPlaceholder shareDescription shareImageMode shareTitle startLabel startStatusLabel submitLabel submitPendingLabel successMessage successTitle'),
    theme: {
      ...scalars(theme, typography + ' accent background card text radius coverUrl showProgress font effect motion transition transitionSpeed imageMode imageFit imagePositionX imagePositionY imageScale imageHeight imageOpacity imageBrightness imageOverlay layout'),
      directStyles: styles(theme.directStyles, 'coverTitle coverBody successTitle successBody coverTitleMobile coverBodyMobile successTitleMobile successBodyMobile', textStyle),
      buttonStyles: styles(theme.buttonStyles, 'start primary back restart startMobile primaryMobile backMobile restartMobile', s => s && scalars(s, 'width offsetX offsetY')),
    },
  }
}

function section(block) {
  const source = block.data ?? {}
  const data = scalars(source, 'align buttonLabel description descriptionSize emptyMessage eyebrow fieldSpacing imageAlt imageFocus imageMode imagePosition imagePositionY imageRatio imageScale imageUrl inputHeight inputSize label name overlayStrength questionSize quote role title')
  if (source.items) data.items = list(source.items).map(item => scalars(item, 'title description value label question answer'))
  if (source.fieldOrder) data.fieldOrder = strings(source.fieldOrder)
  if (source.fieldStyles) data.fieldStyles = styles(source.fieldStyles, null, s => scalars(s, 'width scale mobileWidth mobileScale'))
  return {
    ...scalars(block, 'id type enabled'),
    data,
    style: scalars(block.style, 'layout tone spacing width align pattern elevation motion widthPercent mobileWidthPercent heightPx mobileHeightPx'),
    textStyles: styles(block.textStyles, null, s => s?.mobile ? { ...textStyle(s), mobile: textStyle(s.mobile) } : textStyle(s)),
  }
}

export function publicSite(row) {
  return {
    ...scalars(row, 'slug title'),
    content: {
      ...scalars(row.content, 'brandName'),
      sections: list(row.content?.sections).filter(block => block.enabled !== false).map(section),
    },
    settings: scalars(row.settings, 'footerText showBrand stickyCta'),
    theme: scalars(row.theme, 'mode accent background surface text muted line radius font displayScale bodyScale sectionScale'),
  }
}
