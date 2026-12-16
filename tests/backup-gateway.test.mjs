import test from 'node:test'
import assert from 'node:assert/strict'
import submit from '../netlify/functions/submit-response.mjs'
import { generateFormHTML } from '../src/lib/generateHTML.js'
import { backupResponse, writeBackup } from '../supabase/functions/form-maker-sheet-sync/backup.mjs'
import { responseIdFor } from '../supabase/functions/form-maker-sheet-sync/response-proof.mjs'

const secret = 'c'.repeat(64)
const formId = 'f7286847-e873-439b-9163-7cf902058694'
const answers = { name: 'Local', _formTitle: 'Forged', _ts: 'wrong time' }
const questions = [{ id: 'q1', type: 'short', label: 'name', required: true }]
const admin = { rpc: async name => {
  assert.equal(name, 'sheet_writer_credential_v1')
  return { data: secret }
} }

test('only a fresh stored row can be backed up; caller never receives the proof', async t => {
  const previous = { ...process.env }
  Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'public', FORM_SUBMIT_TOKEN: 'private' })
  t.after(() => {
    for (const k of ['SUPABASE_URL','SUPABASE_ANON_KEY','FORM_SUBMIT_TOKEN']) {
      if (previous[k] === undefined) delete process.env[k]
      else process.env[k] = previous[k]
    }
  })
  let row, job, proof, receipt, status = 201, attempts = 0
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (String(url).includes('/forms?')) return Response.json([{questions}])
    const body = JSON.parse(opts.body)
    if (String(url).endsWith('/responses')) {
      row = body
      return new Response(null,{status})
    }
    if (String(url).endsWith('/form-maker-sheet-sync')) {
      assert.equal(body.action,'backup-response')
      assert.deepEqual(Object.keys(body),['action','proof'])
      if (++attempts === 1) throw Error('ambiguous network result')
      proof = body.proof
      return Response.json({ok:true})
    }
    assert.equal(new URL(url).hostname, 'script.google.com')
    assert.equal(opts.redirect, 'manual')
    assert.equal(body[0],secret)
    assert.ok(Math.abs(Date.now()-body[1]) < 30000)
    receipt = body[2]
    return Response.json({result:'success',responseId:receipt._responseId})
  })
  const send = () => submit(new Request('https://example.invalid/api/submit-response', {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({formId,answers})
  }), {ip:'192.0.2.1',waitUntil(task){job=task}})
  const res = await send()
  assert.deepEqual(await res.json(),{ok:true})
  await job
  assert.equal(attempts,2)
  assert.match(proof,/^[a-f0-9]{64}$/)
  assert.equal(row.id,await responseIdFor(proof))
  assert.match(row.id,/^[a-f0-9-]{14}4[a-f0-9-]{4}[89ab][a-f0-9-]{16}$/)
  assert.deepEqual(row.answers,answers)
  assert.equal(JSON.stringify(row).includes(proof),false)
  let saved = {answers:row.answers,submitted_at:new Date().toISOString(),form:{title:'Official'}}
  let requested
  const client = {...admin,from(table) {
    assert.equal(table,'responses')
    return {
      select(){return this},
      eq(k,v){assert.equal(k,'id');requested=v;return this},
      gte(k,v){assert.equal(k,'submitted_at');assert.ok(Date.now()-Date.parse(v)<185000);return this},
      maybeSingle(){return {data:requested===row.id?saved:null}}
    }
  }}
  assert.equal(await backupResponse(client,row.id),false)
  assert.equal(await backupResponse(client,'d'.repeat(64)),false)
  assert.equal(receipt,undefined)
  assert.equal(await backupResponse(client,proof),true)
  assert.equal(receipt.name,'Local')
  assert.equal(receipt._formTitle,'Official')
  assert.notEqual(receipt._ts,'wrong time')
  assert.equal(receipt._responseId,row.id)
  receipt=undefined
  saved.form.scriptUrl='https://example.invalid/custom'
  assert.equal(await backupResponse(client,proof),true)
  saved=null
  assert.equal(await backupResponse(client,proof),false)
  assert.equal(receipt,undefined)
  status=403
  job=undefined
  assert.equal((await send()).status,502)
  assert.equal(job,undefined)
})

test('fail closed on missing token, bad receipts, invalid JSON or third party redirects',async t=>{
  let calls=0
  const payload={_responseId:formId}
  let result
  t.mock.method(globalThis,'fetch',async()=>{calls++;return result})
  await assert.rejects(writeBackup({rpc:()=>({data:null})},payload))
  assert.equal(calls,0)
  for(result of [Response.json({result:'denied'}),Response.json({result:'success',responseId:'other'}),new Response('not JSON'),Response.redirect('https://example.invalid',302),Response.redirect('https://example.invalid',307)]) {
    await assert.rejects(writeBackup(admin,payload))
  }
  assert.equal(calls,5)
})

test('Google ContentService redirects receive a GET without any key or answers',async t=>{
  let calls=0
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(++calls===1)return Response.redirect('https://script.googleusercontent.com/macros/echo?x=test',302)
    assert.equal(opts.body,undefined)
    assert.equal(opts.headers,undefined)
    assert.equal(opts.redirect,'error')
    return Response.json({result:'success',responseId:formId})
  })
  await writeBackup(admin,{_responseId:formId})
  assert.equal(calls,2)
})

test('hosted forms and previews never post directly to the shared script; exports use validated submission',()=>{
  const render = opts=>generateFormHTML('T',questions,{c1:'#333333',c2:'#ffffff'},opts)
  const legacy='https://script.google.com/macros/s/AKfycby-KqvP9P5agWpkwa_GgH9xKaVQHzwbRZ_JerZOQ-fyHa1SpzRk5jZNSWfMCeg_LctKWw/exec'
  for(const url of ['',legacy,'https://script.google.com/macros/s/AKfycbwuAXvf42y4dN-rscrs1dGoWj7OCHgtlISqLY8hEYxviaBUDkfTOb-N6Q8VIiQbFXKlyQ/exec']){
    assert.match(render({scriptUrl:url}),/const SU='';/)
    assert.ok(!render({scriptUrl:url}).includes('script.google.com'))
    assert.ok(render({standaloneFormId:formId,scriptUrl:url}).includes('const STANDALONE_ID="'+formId+'"'))
    assert.ok(!render({standaloneFormId:formId,scriptUrl:url,waitForSubmit:true}).includes(formId))
  }
  assert.ok(render({scriptUrl:'https://example.invalid/custom'}).includes("const SU='https://example.invalid/custom'"))
})
