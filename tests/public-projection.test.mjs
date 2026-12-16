import test from 'node:test'
import assert from 'node:assert/strict'
import { publicLookup, publicBuilder, publicMaker, publicSite } from '../supabase/functions/public-form/projection.mjs'
import { generateFormHTML } from '../src/lib/generateHTML.js'

const hidden = { owner_id: 'private', sheet_url: 'private', memo: 'private', scriptUrl: 'private', future: 'private' }
const check = data => assert.ok(!JSON.stringify(data).includes('private'))

test('public lookup takes exactly one published slug, never search or list filters', () => {
  const lookup = s => publicLookup('https://example.invalid/?' + s)
  for (const query of ['kind=maker', 'kind=builder&slug=', 'kind=site&slug=a&slug=b', 'kind=site&slug=a&select=*', 'kind=owner&slug=a', 'kind=maker&slug=..%2Fabc', 'kind=builder&slug=*']) {
    assert.equal(lookup(query), null)
  }
  assert.deepEqual(lookup('kind=site&slug=신청-01'), { kind: 'site', slug: '신청-01' })
})

test('application HTML and quiz behaviour are preserved without internal settings', () => {
  const row = { ...hidden, id: 'form', title: 'Apply',
    settings: { ...hidden, qImgData: { q: 'test.png', unused: 'private' },
      look: { ...hidden, ticker: 'News', points: ['A'], landChecks: 'One | Two', landEnd: 'Sign up' } },
    questions: [{ ...hidden, id: 'q', type: 'quiz', label: 'Pick', required: true, options: ['A', 'B'],
      optionDetail: true, optionMeta: [{ ...hidden, desc: 'info' }], correctAnswer: 0, explanation: 'A',
      branches: [{ ...hidden, optionIdx: 0, targetIdx: 1 }] }],
  }
  const result = publicBuilder(row)
  check(result)
  const html = r => generateFormHTML(r.title, r.questions, { c1: '#203050', c2: '#102030' }, r.settings)
  assert.equal(html(result), html({ ...row, settings: { ...row.settings, scriptUrl: '' } }))
  const channel = publicBuilder(row, true)
  check(channel)
  assert.equal(channel.settings, undefined)
  assert.equal(channel.id, 'form')
})

test('project and linked site expose only presentation and input fields', () => {
  const project = publicMaker({ ...hidden, id: 'private', slug: 'demo', theme: { ...hidden, directStyles: { coverBody: { ...hidden, size: 16 } } },
    settings: { ...hidden, submitLabel: 'Submit' }, pages: [{ ...hidden, fields: [{ ...hidden, id: 'q', type: 'consent', consentText: 'Terms' }] }] })
  check(project)
  assert.equal(project.pages[0].fields[0].consentText, 'Terms')
  assert.equal(project.theme.directStyles.coverBody.size, 16)
  const site = publicSite({ ...hidden, id: 'private', form_project_id: 'private', settings: hidden,
    content: { ...hidden, sections: [{ enabled: false, data: { title: 'private' } },
      { ...hidden, type: 'hero', data: { ...hidden, title: 'Apply', items: [{ ...hidden, label: 'One' }] } }] } })
  check(site)
  assert.equal(site.content.sections.length, 1)
  assert.equal(site.content.sections[0].data.title, 'Apply')
})
