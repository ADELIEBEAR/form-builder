import { createClient } from 'npm:@supabase/supabase-js@2.112.0'
import { isBlockedSource } from '../form-maker-submit/security.mjs'
import { publicLookup, publicBuilder, publicMaker, publicSite } from './projection.mjs'

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'apikey, authorization, x-client-info, content-type',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
const missing = () => json({ error: '공개된 폼을 찾을 수 없습니다.' }, 404)
const projectColumns = 'slug,title,description,pages,theme,settings'

// Both legacy anon JWTs and current publishable keys are used by our public clients.
// The key identifies the application, never an editor. Only published records are readable.
function publicKey(key: string | null) {
  if (!key) return false
  if (key === Deno.env.get('SUPABASE_ANON_KEY')) return true
  const keys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}')
  return key.startsWith('sb_publishable_') && Object.values(keys).includes(key)
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'GET') return json({ error: 'GET 요청만 지원합니다.' }, 405)
  if (isBlockedSource(request.headers, Deno.env.get('FORM_MAKER_BLOCKED_CLIENT_IPS') || '')) {
    return json({ error: '요청을 처리할 수 없습니다.' }, 403)
  }
  try {
    if (!publicKey(request.headers.get('apikey'))) return json({ error: '인증 오류' }, 401)
    const lookup = publicLookup(request.url)
    if (!lookup) return missing()
    const { kind, slug } = lookup
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    if (kind === 'builder' || kind === 'channel') {
      const { data, error } = await db.from('forms')
        .select('id,title,questions,settings,theme_c1,theme_c2,cover_url,background_url')
        .eq('is_published', true).eq('slug', slug).maybeSingle()
      if (error) throw error
      if (!data) return missing()
      return kind === 'channel' ? json([publicBuilder(data, true)]) : json(publicBuilder(data))
    }
    if (kind === 'maker') {
      const { data, error } = await db.from('form_maker_projects').select(projectColumns)
        .eq('status', 'published').eq('slug', slug).maybeSingle()
      if (error) throw error
      return data ? json({ project: publicMaker(data) }) : missing()
    }
    const { data: site, error } = await db.from('form_maker_sites')
      .select('slug,title,content,theme,settings,form_project_id,owner_id')
      .eq('status', 'published').eq('slug', slug).maybeSingle()
    if (error) throw error
    if (!site) return missing()
    let project = null
    if (site.form_project_id) {
      const linked = await db.from('form_maker_projects').select(projectColumns)
        .eq('status', 'published').eq('owner_id', site.owner_id).eq('id', site.form_project_id).maybeSingle()
      if (linked.error) throw linked.error
      if (linked.data) project = publicMaker(linked.data)
    }
    return json({ site: publicSite(site), project })
  } catch {
    return json({ error: '일시적으로 폼을 읽을 수 없습니다.' }, 503)
  }
})
