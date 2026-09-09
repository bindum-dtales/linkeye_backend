/**
 * End-to-end API check against a live server and a real database.
 *
 * Covers the workflow the CMS has to support: sign in, build a nested tree,
 * write and publish a page, move and reorder it, upload media, search, and
 * manage release notes — plus the guarantee that none of the write paths are
 * reachable without a token.
 *
 *   npm run test      (requires SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY and an imported database)
 */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import { createApp } from '../src/app.ts'
import { db, many } from '../src/lib/db.ts'

let base = ''
let server: Server
let token = ''
/** Nodes this run created, torn down at the end so the suite is re-runnable. */
const created: string[] = []

interface ApiResponse<T = any> { success: boolean; data?: T; error?: { code: string; message: string } }

async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
  opts: { auth?: boolean } = { auth: true },
): Promise<{ status: number; json: ApiResponse<T> }> {
  const headers: Record<string, string> = {}
  if (opts.auth !== false && token) headers.authorization = `Bearer ${token}`
  if (body !== undefined && !(body instanceof FormData)) headers['content-type'] = 'application/json'

  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as ApiResponse<T> }
}

before(async () => {
  server = createApp().listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
})

after(async () => {
  // Children cascade, so deleting the roots is enough.
  for (const id of created) await db.from('DocNode').delete().eq('id', id)
  await db.from('ReleaseNote').delete().like('slug', 'test-release-%')
  await db.from('Media').delete().eq('originalName', 'test-pixel.png')
  server.close()
})

test('server starts and the database is reachable', async () => {
  const health = await api('GET', '/api/health', undefined, { auth: false })
  assert.equal(health.status, 200)
  assert.equal(health.json.data.status, 'ok')
  assert.ok((await many(db.from('DocNode').select('id'))).length >= 0)
})

test('the imported LinkEye documentation is served', async () => {
  const { status, json } = await api('GET', '/api/docs/tree', undefined, { auth: false })
  assert.equal(status, 200)
  const titles = json.data.map((n: any) => n.title)
  assert.ok(titles.includes('Part I — Home'), `expected imported sections, got ${titles.join(', ')}`)

  const page = await api('GET', '/api/docs/part-i-home/overview', undefined, { auth: false })
  assert.equal(page.status, 200)
  assert.match(page.json.data.html, /<h2/)
  assert.ok(page.json.data.breadcrumb.length >= 2)
  assert.ok(page.json.data.next, 'prev/next spine is wired')
})

test('protected routes reject unauthenticated requests', async () => {
  for (const [method, path] of [
    ['POST', '/api/docs'],
    ['GET', '/api/media'],
    ['POST', '/api/release-notes'],
  ] as const) {
    const { status, json } = await api(method, path, method === 'GET' ? undefined : {}, { auth: false })
    assert.equal(status, 401, `${method} ${path}`)
    assert.equal(json.error?.code, 'UNAUTHORIZED')
  }
})

test('admin login works and rejects a bad password', async () => {
  const bad = await api(
    'POST',
    '/api/auth/login',
    { email: process.env.ADMIN_EMAIL, password: 'definitely-wrong' },
    { auth: false },
  )
  assert.equal(bad.status, 401)

  const good = await api(
    'POST',
    '/api/auth/login',
    { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
    { auth: false },
  )
  assert.equal(good.status, 200)
  token = good.json.data.token
  assert.ok(token)

  const me = await api('GET', '/api/auth/me')
  assert.equal(me.json.data.email, String(process.env.ADMIN_EMAIL).toLowerCase())
})

test('nested folders and pages: create, edit, publish, move, reorder', async () => {
  const folder = await api('POST', '/api/docs', { type: 'FOLDER', title: 'QA Section' })
  assert.equal(folder.status, 201)
  const folderId = folder.json.data.id
  created.push(folderId)
  assert.equal(folder.json.data.path, '/docs/qa-section')
  assert.equal(folder.json.data.status, 'DRAFT')

  const sub = await api('POST', '/api/docs', { type: 'FOLDER', title: 'QA Nested', parentId: folderId })
  const subId = sub.json.data.id
  assert.equal(sub.json.data.path, '/docs/qa-section/qa-nested')

  const page = await api('POST', '/api/docs', {
    type: 'PAGE',
    title: 'QA Page',
    parentId: subId,
    content: '# QA Page\n\n## Authentication\n\nSign in with **SSO** or a local account.',
  })
  const pageId = page.json.data.id
  assert.match(page.json.data.html, /<strong>SSO<\/strong>/)
  assert.equal(page.json.data.headings[0].id, 'authentication')

  // Edit bumps the version and records a revision.
  const edited = await api('PUT', `/api/docs/${pageId}`, {
    title: 'QA Page Renamed',
    content: '## Authentication\n\nUpdated body.',
  })
  assert.equal(edited.json.data.version, 2)
  const revisions = await api('GET', `/api/docs/id/${pageId}/revisions`)
  assert.equal(revisions.json.data.length, 2)

  // Drafts stay invisible to the public until the whole chain is published.
  const hidden = await api('GET', '/docs'.replace('/docs', '/api/docs/qa-section'), undefined, { auth: false })
  assert.equal(hidden.status, 404)

  for (const id of [folderId, subId, pageId]) {
    const published = await api('POST', `/api/docs/${id}/publish`)
    assert.equal(published.json.data.status, 'PUBLISHED')
  }
  const visible = await api('GET', '/api/docs/qa-section/qa-nested/qa-page', undefined, { auth: false })
  assert.equal(visible.status, 200)
  assert.equal(visible.json.data.title, 'QA Page Renamed')

  const unpublished = await api('POST', `/api/docs/${pageId}/unpublish`)
  assert.equal(unpublished.json.data.status, 'DRAFT')
  assert.equal(unpublished.json.data.publishedAt, null)
  await api('POST', `/api/docs/${pageId}/publish`)

  // Moving up one level rewrites the page's path.
  const moved = await api('POST', `/api/docs/${pageId}/move`, { parentId: folderId, order: 0 })
  assert.equal(moved.json.data.path, '/docs/qa-section/qa-page')
  assert.equal(moved.json.data.order, 0)

  // Ordering is dense and follows the ids given.
  const reordered = await api('POST', '/api/docs/reorder', { parentId: folderId, ids: [subId, pageId] })
  assert.deepEqual(
    reordered.json.data.map((n: any) => [n.id, n.order]),
    [[subId, 0], [pageId, 1]],
  )

  // A folder cannot be moved inside its own subtree.
  const cycle = await api('POST', `/api/docs/${folderId}/move`, { parentId: subId })
  assert.equal(cycle.status, 400)
  assert.equal(cycle.json.error?.code, 'INVALID_MOVE')

  // Renaming the parent slug rewrites every descendant path.
  await api('PUT', `/api/docs/${folderId}`, { slug: 'qa-section-renamed' })
  const afterRename = await api('GET', `/api/docs/id/${pageId}`)
  assert.equal(afterRename.json.data.path, '/docs/qa-section-renamed/qa-page')

  // A draft ancestor hides its whole subtree, even from a direct path request.
  await api('POST', `/api/docs/${folderId}/unpublish`)
  const orphaned = await api('GET', '/api/docs/qa-section-renamed/qa-page', undefined, { auth: false })
  assert.equal(orphaned.status, 404)
  const preview = await api('GET', '/api/docs/qa-section-renamed/qa-page')
  assert.equal(preview.status, 200, 'an editor can still preview it')
  const publicSearch = await api('GET', '/api/search?q=Updated%20body', undefined, { auth: false })
  assert.equal(publicSearch.json.data.results.length, 0)
})

test('draft/publish workflow: edits stay private until published, deletes propagate', async () => {
  const section = await api('POST', '/api/docs', { type: 'FOLDER', title: 'QA Publish Section' })
  const sectionId = section.json.data.id
  created.push(sectionId)
  await api('POST', `/api/docs/${sectionId}/publish`)

  // 1. A new page starts as a draft and is invisible to the public.
  const page = await api('POST', '/api/docs', {
    type: 'PAGE',
    title: 'QA Publish Page',
    parentId: sectionId,
    content: 'First published body.',
  })
  const pageId = page.json.data.id
  const url = '/api/docs/qa-publish-section/qa-publish-page'
  assert.equal(page.json.data.status, 'DRAFT')
  assert.equal(page.json.data.hasDraft, false)
  assert.equal((await api('GET', url, undefined, { auth: false })).status, 404)

  // 2. Publishing makes exactly that body public.
  const firstPublish = await api('POST', `/api/docs/${pageId}/publish`)
  assert.equal(firstPublish.json.data.status, 'PUBLISHED')
  const live = await api('GET', url, undefined, { auth: false })
  assert.equal(live.status, 200)
  assert.match(live.json.data.html, /First published body\./)

  // 3. Editing a published page parks the change as a draft. The public keeps
  //    reading the previous version — the guarantee this workflow exists for.
  const edited = await api('PUT', `/api/docs/${pageId}`, {
    title: 'QA Publish Page (revised)',
    content: 'Second, unpublished body.',
  })
  assert.equal(edited.json.data.hasDraft, true)
  assert.equal(edited.json.data.title, 'QA Publish Page', 'live title is untouched by a draft edit')
  assert.equal(edited.json.data.draft.content, 'Second, unpublished body.')

  const stillOld = await api('GET', url, undefined, { auth: false })
  assert.match(stillOld.json.data.html, /First published body\./)
  assert.doesNotMatch(stillOld.json.data.html, /Second, unpublished body\./)
  assert.equal(stillOld.json.data.title, 'QA Publish Page')
  assert.equal(stillOld.json.data.draft, undefined, 'the public payload never carries a draft')

  // The public index must not leak the drafted title either.
  const publicIndex = await api('GET', '/api/docs/index', undefined, { auth: false })
  assert.ok(publicIndex.json.data.byPath['/docs/qa-publish-section/qa-publish-page'])
  assert.equal(publicIndex.json.data.byPath['/docs/qa-publish-section/qa-publish-page'].title, 'QA Publish Page')

  // 4. Publishing promotes the draft, bumps the version and clears the flag.
  const republished = await api('POST', `/api/docs/${pageId}/publish`)
  assert.equal(republished.json.data.hasDraft, false)
  assert.equal(republished.json.data.title, 'QA Publish Page (revised)')
  assert.equal(republished.json.data.version, page.json.data.version + 1)

  const updated = await api('GET', url, undefined, { auth: false })
  assert.match(updated.json.data.html, /Second, unpublished body\./)
  assert.equal(updated.json.data.title, 'QA Publish Page (revised)')

  // Responses are uncacheable, so no reader holds a superseded version.
  const headers = await fetch(base + url)
  assert.equal(headers.headers.get('cache-control'), 'no-store')

  // 5. A draft can be thrown away without touching what is published.
  await api('PUT', `/api/docs/${pageId}`, { content: 'Third body, to be discarded.' })
  assert.equal((await api('GET', `/api/docs/id/${pageId}`)).json.data.hasDraft, true)
  const discarded = await api('POST', `/api/docs/${pageId}/discard-draft`)
  assert.equal(discarded.json.data.hasDraft, false)
  assert.match((await api('GET', url, undefined, { auth: false })).json.data.html, /Second, unpublished body\./)

  // 6. Unpublishing keeps pending edits as the working copy rather than losing them.
  await api('PUT', `/api/docs/${pageId}`, { content: 'Fourth body, kept through unpublish.' })
  const offline = await api('POST', `/api/docs/${pageId}/unpublish`)
  assert.equal(offline.json.data.status, 'DRAFT')
  assert.equal(offline.json.data.hasDraft, false)
  assert.equal(offline.json.data.content, 'Fourth body, kept through unpublish.')
  assert.equal((await api('GET', url, undefined, { auth: false })).status, 404)

  // 7. Deleting removes it from the public side with no rebuild involved.
  await api('POST', `/api/docs/${pageId}/publish`)
  assert.equal((await api('GET', url, undefined, { auth: false })).status, 200)
  const deleted = await api('DELETE', `/api/docs/${pageId}`)
  assert.equal(deleted.json.data.deleted, true)
  assert.equal((await api('GET', url, undefined, { auth: false })).status, 404)
  const afterDelete = await api('GET', '/api/docs/index', undefined, { auth: false })
  assert.equal(afterDelete.json.data.byPath['/docs/qa-publish-section/qa-publish-page'], undefined)
})

test('embedded media survives rendering and scripts do not', async () => {
  const page = await api('POST', '/api/docs', {
    type: 'PAGE',
    title: 'QA Embeds',
    content:
      '<video src="/uploads/clip.mp4" controls></video>\n\n' +
      '<iframe src="https://example.com/embed" title="Demo"></iframe>\n\n' +
      '<script>alert(1)</script>\n\n' +
      '<img src="/uploads/pic.png" alt="Diagram" onerror="alert(1)">',
  })
  created.push(page.json.data.id)
  const html = page.json.data.html as string

  assert.match(html, /<video[^>]+src="\/uploads\/clip\.mp4"/)
  assert.match(html, /<iframe[^>]+src="https:\/\/example\.com\/embed"/)
  assert.match(html, /<img[^>]+alt="Diagram"/)
  assert.doesNotMatch(html, /<script/)
  assert.doesNotMatch(html, /onerror/)
})

test('search finds page content and reports its section', async () => {
  const { status, json } = await api('GET', '/api/search?q=authentication', undefined, { auth: false })
  assert.equal(status, 200)
  assert.ok(json.data.results.length > 0)
  const hit = json.data.results[0]
  assert.ok(hit.title && hit.path && typeof hit.score === 'number')

  const empty = await api('GET', '/api/search?q=', undefined, { auth: false })
  assert.deepEqual(empty.json.data.results, [])
})

test('media upload, reuse, replace and delete', async () => {
  // Smallest valid PNG.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const form = new FormData()
  form.append('file', new Blob([png], { type: 'image/png' }), 'test-pixel.png')
  form.append('alt', 'A test pixel')

  const uploaded = await api('POST', '/api/media', form)
  assert.equal(uploaded.status, 201)
  const media = uploaded.json.data
  assert.equal(media.mimeType, 'image/png')
  assert.equal(media.alt, 'A test pixel')

  // The stored URL actually serves the bytes back — that is what "reuse" means.
  const fetched = await fetch(media.url.replace(/^https?:\/\/[^/]+/, base))
  assert.equal(fetched.status, 200)

  const listed = await api('GET', '/api/media?type=image')
  assert.ok(listed.json.data.items.some((m: any) => m.id === media.id))

  const replacement = new FormData()
  replacement.append('file', new Blob([png], { type: 'image/png' }), 'test-pixel.png')
  const replaced = await api('PUT', `/api/media/${media.id}`, replacement)
  assert.notEqual(replaced.json.data.filename, media.filename)

  assert.equal((await api('DELETE', `/api/media/${media.id}`)).status, 200)
  assert.equal((await api('DELETE', `/api/media/${media.id}`)).status, 404)

  const rejected = new FormData()
  rejected.append('file', new Blob([Buffer.from('#!/bin/sh')], { type: 'application/x-sh' }), 'evil.sh')
  const bad = await api('POST', '/api/media', rejected)
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error?.code, 'UNSUPPORTED_MEDIA_TYPE')
})

test('release notes: create, edit, publish, unpublish, delete', async () => {
  const note = await api('POST', '/api/release-notes', {
    version: '2.4.0',
    title: 'Test Release 2.4.0',
    slug: 'test-release-240',
    content: '## Added\n\n- Documentation CMS.',
  })
  assert.equal(note.status, 201)
  const id = note.json.data.id
  assert.match(note.json.data.html, /<li>Documentation CMS.<\/li>/)

  // Drafts are admin-only.
  assert.equal((await api('GET', '/api/release-notes/test-release-240', undefined, { auth: false })).status, 404)

  await api('POST', `/api/release-notes/${id}/publish`)
  const published = await api('GET', '/api/release-notes/test-release-240', undefined, { auth: false })
  assert.equal(published.status, 200)
  assert.equal(published.json.data.status, 'PUBLISHED')

  const edited = await api('PUT', `/api/release-notes/${id}`, { title: 'Test Release 2.4.0 (revised)' })
  assert.equal(edited.json.data.title, 'Test Release 2.4.0 (revised)')

  await api('POST', `/api/release-notes/${id}/unpublish`)
  assert.equal((await api('GET', '/api/release-notes', undefined, { auth: false })).json.data
    .some((n: any) => n.id === id), false)

  assert.equal((await api('DELETE', `/api/release-notes/${id}`)).status, 200)
})

test('validation and unknown routes return the standard error envelope', async () => {
  const invalid = await api('POST', '/api/docs', { type: 'SOMETHING', title: '' })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.json.error?.code, 'VALIDATION_ERROR')

  const missing = await api('GET', '/api/nope', undefined, { auth: false })
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error?.code, 'ROUTE_NOT_FOUND')

  const noDoc = await api('GET', '/api/docs/does-not-exist', undefined, { auth: false })
  assert.equal(noDoc.json.error?.code, 'DOCUMENT_NOT_FOUND')
})
