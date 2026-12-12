/**
 * Product-space isolation, scaffolding and draft visibility — pure unit tests.
 *
 *   npm run test:unit
 *
 * No database: fixture rows go straight through indexFrom()/spaceIndexFrom(),
 * the same code /api/docs/index and /api/spaces/:space run on real rows. The
 * dummy env below satisfies src/config/env.ts; nothing ever connects to it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.SUPABASE_URL ??= 'https://unit-test.invalid'
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'unit-test-key-not-a-real-secret'
process.env.JWT_SECRET ??= 'unit-test-jwt-secret-not-a-real-secret'
process.env.NODE_ENV = 'test'
process.env.UPLOAD_DIR = new URL('../node_modules/.cache/unit-uploads', import.meta.url).pathname

const { indexFrom, spaceIndexFrom, placeholderAt } = await import('../src/services/docs.ts')
const { SPACES, MATRIX_GROUPS } = await import('../src/lib/spaces.ts')
type DocNode = import('../src/lib/types.ts').DocNode

let seq = 0
function row(path: string, type: 'FOLDER' | 'PAGE', status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED', parent?: DocNode): DocNode {
  const slug = path.split('/').at(-1)!
  return {
    id: `n${++seq}`, parentId: parent?.id ?? null, type, title: slug.toUpperCase(), slug, path,
    description: null, order: seq, status, content: type === 'PAGE' ? `# ${slug}` : null,
    html: type === 'PAGE' ? `<h1>${slug}</h1><p>body of ${slug}</p>` : null,
    draftTitle: status === 'PUBLISHED' ? `${slug} (unpublished edit)` : null,
    draftDescription: null, draftContent: null, draftHtml: null, draftMetadata: null,
    hasDraft: status === 'PUBLISHED', metadata: null, version: 1,
    publishedAt: status === 'PUBLISHED' ? '2026-12-01T00:00:00.000' : null,
    authorId: null, createdAt: '2026-12-01T00:00:00.000', updatedAt: '2026-12-01T00:00:00.000',
  }
}

function fixture({ withMatrix = true } = {}): DocNode[] {
  seq = 0
  const gs = row('/docs/getting-started', 'FOLDER')
  const neo = row('/docs/neo', 'FOLDER')
  const v1 = row('/docs/neo/v1', 'FOLDER', 'PUBLISHED', neo)
  const rows = [
    gs,
    row('/docs/getting-started/about', 'PAGE', 'PUBLISHED', gs),
    row('/docs/getting-started/secret-draft', 'PAGE', 'DRAFT', gs),
    neo, v1,
    row('/docs/neo/v1/intro', 'PAGE', 'PUBLISHED', v1),
  ]
  if (withMatrix) {
    const matrix = row('/docs/matrix', 'FOLDER')
    const mgs = row('/docs/matrix/getting-started', 'FOLDER', 'PUBLISHED', matrix)
    const ops = row('/docs/matrix/operations', 'FOLDER', 'DRAFT', matrix)
    rows.push(matrix, mgs, row('/docs/matrix/getting-started/login', 'PAGE', 'PUBLISHED', mgs), ops,
      row('/docs/matrix/operations/hidden', 'PAGE', 'PUBLISHED', ops))
  }
  return rows
}

const space = (id: string) => SPACES.find((s) => s.id === id)!
const anon = (rows = fixture()) => indexFrom(rows, {})
const editor = (rows = fixture()) => indexFrom(rows, { includeDrafts: true })
const MATRIX_ORDER = [
  'Getting Started', 'Navigating the Platform', 'Command Center', 'Operations', 'Assets',
  'Configuration', 'Security Audit', 'Network Policies', 'Connectivity', 'Agentic NetOps',
  'Administration', 'Common Tasks', 'Troubleshooting and FAQ',
]

test('Matrix groups are defined in the exact brief order', () => {
  assert.deepEqual(MATRIX_GROUPS.map((g) => g.title), MATRIX_ORDER)
})

test('Matrix with no content at all: 13 empty placeholder groups, in order', () => {
  const s = spaceIndexFrom(anon(fixture({ withMatrix: false })), space('matrix'))
  assert.equal(s.root?.placeholder, true)
  assert.equal(s.root?.path, '/docs/matrix')
  assert.deepEqual(s.tree.map((n) => n.title), MATRIX_ORDER)
  assert.ok(s.tree.every((n) => n.placeholder && n.kind === 'folder' && n.children?.length === 0))
  assert.equal(s.empty, true)
  assert.deepEqual(s.flat, [])
})

test('Matrix with partial content: real groups kept, missing ones filled in', () => {
  const s = spaceIndexFrom(anon(), space('matrix'))
  assert.equal(s.root?.placeholder, undefined)
  const gs = s.tree.find((n) => n.slug === 'getting-started')!
  assert.equal(gs.placeholder, undefined)
  assert.deepEqual(gs.children?.map((c) => c.path), ['/docs/matrix/getting-started/login'])
  assert.equal(s.tree.length, 13)
  assert.deepEqual(new Set(s.tree.map((n) => n.slug)), new Set(MATRIX_GROUPS.map((g) => g.slug)))
})

test('Matrix never contains Neo or legacy-guide records', () => {
  const s = spaceIndexFrom(editor(), space('matrix'))
  for (const path of [...Object.keys(s.byPath), ...Object.keys(s.foldersByPath), ...s.flat.map((f) => f.path)]) {
    assert.ok(path.startsWith('/docs/matrix'), path)
  }
  assert.ok(s.searchEntries.every((e) => e.space === 'matrix'))
})

test('A draft folder hides itself and its subtree from anonymous readers', () => {
  const s = spaceIndexFrom(anon(), space('matrix'))
  const ops = s.tree.find((n) => n.slug === 'operations')!
  assert.equal(ops.placeholder, true, 'draft group is shown only as an empty placeholder')
  assert.equal(ops.children?.length, 0)
  assert.equal(s.byPath['/docs/matrix/operations/hidden'], undefined)
  const e = spaceIndexFrom(editor(), space('matrix'))
  assert.ok(e.byPath['/docs/matrix/operations/hidden'], 'editors see drafts')
})

test('Neo V1 and V2 are isolated from each other and from the legacy guide', () => {
  const v1 = spaceIndexFrom(anon(), space('neo-v1'))
  const v2 = spaceIndexFrom(anon(), space('neo-v2'))
  assert.deepEqual(Object.keys(v1.byPath), ['/docs/neo/v1/intro'])
  assert.equal(v2.root?.placeholder, true)
  assert.equal(v2.empty, true)
  assert.deepEqual(v2.root?.breadcrumb?.map((c) => c.label), ['Documentation', 'NEO', 'V2'])
})

test('SiteIntel is an empty placeholder until content exists', () => {
  const s = spaceIndexFrom(anon(), space('siteintel'))
  assert.equal(s.root?.placeholder, true)
  assert.deepEqual(s.tree, [])
  assert.equal(s.empty, true)
})

test('Legacy Neo User Guide excludes product roots and hides drafts publicly', () => {
  const s = spaceIndexFrom(anon(), space('neo-guide'))
  assert.deepEqual(s.tree.map((n) => n.path), ['/docs/getting-started'])
  assert.deepEqual(Object.keys(s.byPath), ['/docs/getting-started/about'])
  const e = spaceIndexFrom(editor(), space('neo-guide'))
  assert.ok(e.byPath['/docs/getting-started/secret-draft'])
})

test('Prev/next never crosses a product boundary', () => {
  const idx = anon()
  for (const page of Object.values(idx.byPath)) {
    const own = SPACES.find((s) => s.root && page.path.startsWith(s.root + '/'))?.id ?? 'neo-guide'
    for (const ref of [page.prev, page.next]) {
      if (!ref) continue
      const other = SPACES.find((s) => s.root && ref.path.startsWith(s.root + '/'))?.id ?? 'neo-guide'
      assert.equal(other, own, `${page.path} -> ${ref.path}`)
    }
  }
})

test('Anonymous payloads never carry pending draft edits', () => {
  const idx = anon()
  const json = JSON.stringify(idx)
  assert.ok(!json.includes('unpublished edit'), 'draftTitle leaked')
  assert.ok(!json.includes('secret-draft'), 'DRAFT page leaked')
  assert.ok(Object.values(idx.byPath).every((n) => n.draft === undefined))
})

test('Path lookup serves scaffold folders as placeholders, nothing else', () => {
  const idx = anon(fixture({ withMatrix: false }))
  const m = placeholderAt(idx, '/docs/matrix')
  assert.equal(m?.placeholder, true)
  assert.equal(m?.children?.length, 13)
  assert.equal(placeholderAt(idx, '/docs/matrix/connectivity')?.title, 'Connectivity')
  assert.equal(placeholderAt(idx, '/docs/neo/v2')?.placeholder, true)
  assert.equal(placeholderAt(idx, '/docs/neo/v1'), undefined, 'real folder is never replaced')
  assert.equal(placeholderAt(idx, '/docs/matrix/made-up'), undefined)
  assert.equal(placeholderAt(idx, '/docs/getting-started/secret-draft'), undefined)
})
