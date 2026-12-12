/**
 * Documentation tree operations.
 *
 * The tree is one self-referencing table; this module owns the three
 * invariants that a raw Prisma call would break:
 *
 *   1. `path` is `parent.path + '/' + slug`, unique, and rewritten across the
 *      whole subtree when a node is renamed or moved.
 *   2. `slug` is unique among siblings, de-duplicated on write.
 *   3. `order` is dense (0..n-1) within each parent, so ordering is total and
 *      deterministic — no ties to break at read time.
 */
import { byParent, db, iso, many, maybe, newId, now, one } from '../lib/db.ts'
import type { DocNode, Json, NodeType, Status } from '../lib/types.ts'
import { ApiError } from '../lib/errors.ts'
import { collectHeadings, renderMarkdown, slugify, toPlainText } from '../lib/markdown.ts'
import { RESERVED_ROOT_SLUGS, spaceOf, type SpaceId } from '../lib/spaces.ts'

export const ROOT_PATH = '/docs'

export interface Crumb { label: string; href?: string }
export interface NavRef { title: string; path: string; folderTitle: string }

/* ------------------------------------------------------------ serialisation */

export interface SerializedNode {
  id: string
  kind: 'folder' | 'page'
  parentId: string | null
  slug: string
  path: string
  title: string
  description?: string
  order: number
  status: Status
  version: number
  metadata: Json | null
  publishedAt: string | null
  createdAt: string
  updatedAt: string
  headings: ReturnType<typeof collectHeadings>
  /** True when unpublished edits are waiting behind the published version. */
  hasDraft: boolean
  /**
   * The pending edits themselves. Present only for a signed-in editor
   * (`drafts: true`) and only while `hasDraft` — an anonymous reader never
   * sees this key, so the public payload is byte-for-byte what it always was.
   */
  draft?: { title: string; description: string; content: string; html: string; metadata: Json | null }
  /** Folders only: true when the folder carries an index body of its own. */
  hasIndex?: boolean
  content?: string
  html?: string
  breadcrumb?: Crumb[]
  children?: SerializedNode[]
  prev?: NavRef
  next?: NavRef
}

/**
 * `title`, `description`, `content` and `html` are always the PUBLISHED
 * version, which is what keeps the public API contract unchanged. Pending
 * edits ride alongside under `draft`, and only for `drafts: true` callers.
 */
export function serialize(node: DocNode, opts: { body?: boolean; drafts?: boolean } = {}): SerializedNode {
  const html = node.html ?? ''
  const base: SerializedNode = {
    id: node.id,
    kind: node.type === 'FOLDER' ? 'folder' : 'page',
    parentId: node.parentId,
    slug: node.slug,
    path: node.path,
    title: node.title,
    ...(node.description ? { description: node.description } : {}),
    order: node.order,
    status: node.status,
    version: node.version,
    metadata: node.metadata ?? null,
    publishedAt: iso(node.publishedAt),
    createdAt: iso(node.createdAt)!,
    updatedAt: iso(node.updatedAt)!,
    headings: collectHeadings(html),
    hasDraft: Boolean(node.hasDraft),
  }
  if (node.type === 'FOLDER') base.hasIndex = html.length > 0
  if (opts.body !== false) {
    base.content = node.content ?? ''
    base.html = html
    if (opts.drafts && node.hasDraft) {
      base.draft = {
        title: node.draftTitle ?? node.title,
        description: node.draftDescription ?? '',
        content: node.draftContent ?? '',
        html: node.draftHtml ?? '',
        metadata: node.draftMetadata ?? node.metadata ?? null,
      }
    }
  }
  return base
}

/* -------------------------------------------------------------- primitives */

async function loadAll(): Promise<DocNode[]> {
  // ponytail: whole tree in memory. Documentation sets are hundreds of nodes;
  // move to a recursive CTE if this ever grows past a few thousand.
  return many<DocNode>(
    db.from('DocNode').select('*').order('parentId', { ascending: true }).order('order', { ascending: true }),
  )
}

async function parentOrThrow(parentId: string | null): Promise<DocNode | null> {
  if (!parentId) return null
  const parent = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', parentId).maybeSingle())
  if (!parent) throw ApiError.notFound('PARENT_NOT_FOUND', 'Parent folder not found')
  if (parent.type !== 'FOLDER') throw ApiError.badRequest('INVALID_PARENT', 'Only folders can contain children')
  return parent
}

const joinPath = (parentPath: string | null, slug: string) => `${parentPath ?? ROOT_PATH}/${slug}`

/** Sibling-unique slug: `overview`, `overview-2`, `overview-3`, ... */
async function uniqueSlug(parentId: string | null, base: string, excludeId?: string): Promise<string> {
  const root = slugify(base) || 'untitled'
  const siblings = await many<{ id: string; slug: string }>(
    byParent(db.from('DocNode').select('id, slug'), parentId),
  )
  const taken = new Set(siblings.filter((s) => s.id !== excludeId).map((s) => s.slug))
  // Routed by the portal itself (e.g. /docs/release-notes), so never a node.
  if (parentId === null) for (const reserved of RESERVED_ROOT_SLUGS) taken.add(reserved)
  if (!taken.has(root)) return root
  for (let n = 2; ; n += 1) if (!taken.has(`${root}-${n}`)) return `${root}-${n}`
}

/** The new `path` for every descendant after a rename or a move. */
function subtreePaths(all: DocNode[], rootId: string, rootPath: string): { id: string; path: string }[] {
  const children = new Map<string | null, DocNode[]>()
  for (const n of all) {
    const list = children.get(n.parentId) ?? []
    list.push(n)
    children.set(n.parentId, list)
  }

  const updates: { id: string; path: string }[] = []
  const walk = (id: string, path: string): void => {
    for (const child of children.get(id) ?? []) {
      const childPath = joinPath(path, child.slug)
      updates.push({ id: child.id, path: childPath })
      walk(child.id, childPath)
    }
  }
  walk(rootId, rootPath)
  return updates
}

/**
 * Applies path rewrites parent-first.
 *
 * ponytail: PostgREST exposes no transaction, so this is a sequence of
 * statements rather than the atomic one Prisma issued. A failure part way
 * through leaves some descendants on their old path; re-running the same move
 * repairs it. Promote to a Postgres function called over `db.rpc()` if a
 * partial rewrite ever actually bites.
 */
async function applyPaths(updates: { id: string; path: string }[]): Promise<void> {
  const stamp = now()
  for (const u of updates) {
    await maybe(db.from('DocNode').update({ path: u.path, updatedAt: stamp }).eq('id', u.id).select('id').maybeSingle())
  }
}

/** Guards against making a folder its own ancestor. */
function isDescendant(all: DocNode[], ancestorId: string, candidateId: string): boolean {
  const byId = new Map(all.map((n) => [n.id, n]))
  let cursor = byId.get(candidateId)?.parentId ?? null
  while (cursor) {
    if (cursor === ancestorId) return true
    cursor = byId.get(cursor)?.parentId ?? null
  }
  return false
}

/** Collapses a parent's children back onto 0..n-1 after a removal or insert. */
async function densify(parentId: string | null): Promise<void> {
  const siblings = await many<{ id: string; order: number }>(
    byParent(db.from('DocNode').select('id, order'), parentId).order('order', { ascending: true }),
  )
  const stamp = now()
  for (const [index, s] of siblings.entries()) {
    if (s.order === index) continue // already dense: skip the round trip
    await maybe(db.from('DocNode').update({ order: index, updatedAt: stamp }).eq('id', s.id).select('id').maybeSingle())
  }
}

/* ------------------------------------------------------------------ writes */

export interface NodeInput {
  type?: NodeType
  parentId?: string | null
  title?: string
  slug?: string
  description?: string | null
  content?: string | null
  metadata?: Json | null
  status?: Status
}

export async function createNode(input: NodeInput & { type: NodeType; title: string }, authorId?: string) {
  const parent = await parentOrThrow(input.parentId ?? null)
  const parentId = parent?.id ?? null
  const slug = await uniqueSlug(parentId, input.slug ?? input.title)
  const content = input.content ?? null
  const siblings = await many<{ id: string }>(byParent(db.from('DocNode').select('id'), parentId))
  const stamp = now()

  const node = await one<DocNode>(
    db
      .from('DocNode')
      .insert({
        id: newId(),
        type: input.type,
        parentId,
        title: input.title,
        slug,
        path: joinPath(parent?.path ?? null, slug),
        description: input.description ?? null,
        content,
        html: content ? renderMarkdown(content) : null,
        metadata: input.metadata ?? null,
        status: input.status ?? 'DRAFT',
        version: 1,
        order: siblings.length,
        publishedAt: input.status === 'PUBLISHED' ? stamp : null,
        authorId: authorId ?? null,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .select('*')
      .single(),
  )

  if (content) await recordRevision(node, authorId)
  return node
}

/** Cleared draft columns — the shape written whenever nothing is pending. */
const NO_DRAFT = {
  draftTitle: null,
  draftDescription: null,
  draftContent: null,
  draftHtml: null,
  draftMetadata: null,
  hasDraft: false,
} as const

/** The values an editor is currently working on: the draft if any, else live. */
function workingCopy(node: DocNode) {
  return node.hasDraft
    ? {
        title: node.draftTitle ?? node.title,
        description: node.draftDescription,
        content: node.draftContent,
        metadata: node.draftMetadata ?? node.metadata,
      }
    : { title: node.title, description: node.description, content: node.content, metadata: node.metadata }
}

/**
 * Saves an edit.
 *
 * Where the edit lands depends on whether the node is public:
 *
 *   PUBLISHED — title, description and body go to the draft columns. The live
 *     columns are what `GET /api/docs/*` serves, so the reader keeps seeing the
 *     published version until someone calls `publishNode`.
 *
 *   DRAFT — the node is not public at all, so its live columns *are* its draft
 *     and the edit is written straight to them, exactly as before.
 *
 * `slug` stays immediate in both cases: it rewrites `path` across the subtree,
 * which has to stay consistent with what is already published.
 *
 * `metadata` used to be immediate too. It is editorial after all — the
 * Documentation Home page keeps its eyebrow and section-list heading there —
 * so it now follows the same rule as the text above: parked on a PUBLISHED
 * node, written straight through on a DRAFT one.
 */
export async function updateNode(id: string, input: NodeInput, authorId?: string) {
  const existing = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', id).maybeSingle())
  if (!existing) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation node not found')

  const data: Record<string, unknown> = { updatedAt: now() }

  const empty = (value: string | null | undefined) => (value ? value : null)
  const sameJson = (a: Json | null | undefined, b: Json | null | undefined) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  let contentChanged = false

  if (existing.status === 'PUBLISHED') {
    const current = workingCopy(existing)
    const next = {
      title: input.title ?? current.title,
      description: input.description !== undefined ? empty(input.description) : empty(current.description),
      content: input.content !== undefined ? empty(input.content) : empty(current.content),
      metadata: input.metadata !== undefined ? (input.metadata ?? null) : (current.metadata ?? null),
    }
    // An edit that lands back on the published values leaves nothing pending,
    // so the "unpublished changes" badge clears itself rather than lying.
    const differs =
      next.title !== existing.title ||
      next.description !== empty(existing.description) ||
      next.content !== empty(existing.content) ||
      !sameJson(next.metadata, existing.metadata)

    Object.assign(
      data,
      differs
        ? {
            draftTitle: next.title,
            draftDescription: next.description,
            draftContent: next.content,
            draftHtml: next.content ? renderMarkdown(next.content) : null,
            draftMetadata: next.metadata,
            hasDraft: true,
          }
        : NO_DRAFT,
    )
  } else {
    if (input.metadata !== undefined) data.metadata = input.metadata ?? null
    if (input.title !== undefined) data.title = input.title
    if (input.description !== undefined) data.description = input.description
    contentChanged = input.content !== undefined && input.content !== existing.content
    if (contentChanged) {
      data.content = input.content
      data.html = input.content ? renderMarkdown(input.content) : null
      data.version = existing.version + 1
    }
  }

  if (input.status !== undefined && input.status !== existing.status) {
    data.status = input.status
    data.publishedAt = input.status === 'PUBLISHED' ? now() : null
  }

  // An explicit slug change rewrites this node's path and its whole subtree.
  let newPath: string | undefined
  if (input.slug !== undefined) {
    const slug = await uniqueSlug(existing.parentId, input.slug, id)
    const parent = existing.parentId
      ? await maybe<DocNode>(db.from('DocNode').select('*').eq('id', existing.parentId).maybeSingle())
      : null
    newPath = joinPath(parent?.path ?? null, slug)
    data.slug = slug
    data.path = newPath
  }

  const all = newPath ? await loadAll() : []
  const updated = await one<DocNode>(db.from('DocNode').update(data).eq('id', id).select('*').single())
  if (newPath) await applyPaths(subtreePaths(all, id, newPath))
  if (contentChanged) await recordRevision(updated, authorId)
  return updated
}

/**
 * Publishes a node: the one operation that moves content onto the public side.
 *
 * Any pending draft is promoted onto the live columns first, so the reader and
 * the editor converge on the same text the moment this returns. The markdown is
 * re-rendered here rather than trusting `draftHtml`, which guarantees the
 * published `html` always matches the published `content`.
 *
 * Publishing a node with nothing pending is still meaningful: it flips a DRAFT
 * node public for the first time.
 */
export async function publishNode(id: string, authorId?: string) {
  const node = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', id).maybeSingle())
  if (!node) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation node not found')

  const stamp = now()
  const data: Record<string, unknown> = {
    status: 'PUBLISHED',
    publishedAt: node.hasDraft ? stamp : (node.publishedAt ?? stamp),
    updatedAt: stamp,
  }

  if (node.hasDraft) {
    const content = node.draftContent
    Object.assign(data, NO_DRAFT, {
      title: node.draftTitle ?? node.title,
      description: node.draftDescription,
      content,
      html: content ? renderMarkdown(content) : null,
      // `??` rather than a bare read: a node drafted before draftMetadata
      // existed has NULL there and must keep the metadata it already has.
      metadata: node.draftMetadata ?? node.metadata,
      version: node.version + 1,
    })
  }

  const updated = await one<DocNode>(db.from('DocNode').update(data).eq('id', id).select('*').single())
  if (node.hasDraft) await recordRevision(updated, authorId)
  return updated
}

/**
 * Takes a node off the public side.
 *
 * A pending draft is promoted as it goes: the node is no longer public, so its
 * live columns become the working copy again and the editor keeps its latest
 * text instead of silently reverting to the last published version.
 */
export async function unpublishNode(id: string) {
  const node = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', id).maybeSingle())
  if (!node) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation node not found')

  const data: Record<string, unknown> = { status: 'DRAFT', publishedAt: null, updatedAt: now() }
  if (node.hasDraft) {
    const content = node.draftContent
    Object.assign(data, NO_DRAFT, {
      title: node.draftTitle ?? node.title,
      description: node.draftDescription,
      content,
      html: content ? renderMarkdown(content) : null,
      metadata: node.draftMetadata ?? node.metadata,
    })
  }

  return one<DocNode>(db.from('DocNode').update(data).eq('id', id).select('*').single())
}

/** Throws away pending edits and returns the node to its published version. */
export async function discardDraft(id: string) {
  const node = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', id).maybeSingle())
  if (!node) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation node not found')
  if (!node.hasDraft) return node
  return one<DocNode>(
    db.from('DocNode').update({ ...NO_DRAFT, updatedAt: now() }).eq('id', id).select('*').single(),
  )
}

/** Kept for callers that set a status directly; publish/unpublish own the workflow. */
export async function setStatus(id: string, status: Status) {
  return status === 'PUBLISHED' ? publishNode(id) : unpublishNode(id)
}

export async function moveNode(id: string, parentId: string | null, order?: number) {
  const node = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', id).maybeSingle())
  if (!node) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation node not found')

  const all = await loadAll()
  if (parentId === id) throw ApiError.badRequest('INVALID_MOVE', 'A node cannot be its own parent')
  if (parentId && isDescendant(all, id, parentId)) {
    throw ApiError.badRequest('INVALID_MOVE', 'A folder cannot be moved inside its own subtree')
  }

  const parent = await parentOrThrow(parentId)
  const slug = await uniqueSlug(parentId, node.slug, id)
  const newPath = joinPath(parent?.path ?? null, slug)
  const destSiblings = all.filter((n) => n.parentId === parentId && n.id !== id)
  const target = Math.min(Math.max(order ?? destSiblings.length, 0), destSiblings.length)
  const oldParentId = node.parentId
  const stamp = now()

  // Open a slot at `target`. PostgREST has no atomic increment, so the shifted
  // orders are computed here and written individually; densify() below repairs
  // the sequence either way, which is what makes that safe.
  for (const sibling of destSiblings) {
    if (sibling.order < target) continue
    await maybe(
      db.from('DocNode').update({ order: sibling.order + 1, updatedAt: stamp }).eq('id', sibling.id).select('id').maybeSingle(),
    )
  }

  const moved = await one<DocNode>(
    db
      .from('DocNode')
      .update({ parentId, slug, path: newPath, order: target, updatedAt: stamp })
      .eq('id', id)
      .select('*')
      .single(),
  )
  await applyPaths(subtreePaths(all, id, newPath))

  await densify(parentId)
  if (oldParentId !== parentId) await densify(oldParentId)
  return moved
}

/** Applies an explicit sibling order. Ids not listed keep their relative tail order. */
export async function reorder(parentId: string | null, ids: string[]) {
  const siblings = await many<DocNode>(
    byParent(db.from('DocNode').select('*'), parentId).order('order', { ascending: true }),
  )
  const known = new Set(siblings.map((s) => s.id))
  const unknown = ids.filter((id) => !known.has(id))
  if (unknown.length) {
    throw ApiError.badRequest('INVALID_REORDER', `Not children of the given parent: ${unknown.join(', ')}`)
  }

  const ordered = [...ids, ...siblings.map((s) => s.id).filter((id) => !ids.includes(id))]
  const stamp = now()
  for (const [index, nodeId] of ordered.entries()) {
    await maybe(db.from('DocNode').update({ order: index, updatedAt: stamp }).eq('id', nodeId).select('id').maybeSingle())
  }
  return many<DocNode>(byParent(db.from('DocNode').select('*'), parentId).order('order', { ascending: true }))
}

export async function deleteNode(id: string) {
  const node = await maybe<DocNode>(db.from('DocNode').select('*').eq('id', id).maybeSingle())
  if (!node) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation node not found')
  await maybe(db.from('DocNode').delete().eq('id', id).select('id').maybeSingle()) // children cascade at the DB level
  await densify(node.parentId)
}

async function recordRevision(node: DocNode, authorId?: string): Promise<void> {
  // onConflict + ignoreDuplicates reproduces Prisma's `upsert` with an empty
  // update: first revision for this version wins, later ones are no-ops.
  await maybe(
    db
      .from('Revision')
      .upsert(
        {
          id: newId(),
          nodeId: node.id,
          version: node.version,
          title: node.title,
          content: node.content,
          authorId: authorId ?? null,
          createdAt: now(),
        },
        { onConflict: 'nodeId,version', ignoreDuplicates: true },
      )
      .select('id')
      .maybeSingle(),
  )
}

/* ------------------------------------------------------------------- reads */

/**
 * `includeDrafts` means "the caller is a signed-in editor": it both reveals
 * DRAFT nodes and attaches pending edits under `draft`.
 */
interface TreeOpts { includeDrafts?: boolean }

function assemble(all: DocNode[], opts: TreeOpts) {
  const visible = opts.includeDrafts ? all : all.filter((n) => n.status === 'PUBLISHED')
  const byParent = new Map<string | null, DocNode[]>()
  for (const n of visible) {
    const list = byParent.get(n.parentId) ?? []
    list.push(n)
    byParent.set(n.parentId, list)
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  }
  // Drafts hide their descendants too: a child whose parent is filtered out is
  // unreachable, so it must not surface at the root.
  const present = new Set(visible.map((n) => n.id))
  for (const [parentId, list] of byParent) {
    if (parentId !== null && !present.has(parentId)) byParent.delete(parentId)
  }
  return byParent
}

export interface DocIndex {
  tree: SerializedNode[]
  byPath: Record<string, SerializedNode>
  foldersByPath: Record<string, SerializedNode>
  flat: NavRef[]
  searchEntries: {
    path: string
    title: string
    description: string
    folderTitle: string
    haystack: string
    /** The documentation space the page belongs to; absent outside any space. */
    space?: SpaceId
  }[]
}

/**
 * The whole navigable tree in one response — nested nodes, breadcrumbs, the
 * prev/next spine and the search corpus. Article bodies are omitted; fetch a
 * page by path to get its HTML.
 */
export async function buildIndex(opts: TreeOpts = {}): Promise<DocIndex> {
  const all = await loadAll()
  const byParent = assemble(all, opts)

  const byPath: Record<string, SerializedNode> = {}
  const foldersByPath: Record<string, SerializedNode> = {}
  const flat: NavRef[] = []
  const searchEntries: DocIndex['searchEntries'] = []
  const bodies = new Map(all.map((n) => [n.id, n]))

  const build = (node: DocNode, crumbs: Crumb[], folderTitle: string): SerializedNode => {
    const self = serialize(node, { body: false, drafts: opts.includeDrafts })
    self.breadcrumb = [...crumbs, { label: node.title }]
    const childCrumbs: Crumb[] = [...crumbs, { label: node.title, href: node.path }]

    if (node.type === 'FOLDER') {
      foldersByPath[node.path] = self
      self.children = (byParent.get(node.id) ?? []).map((c) => build(c, childCrumbs, node.title))
      return self
    }

    byPath[node.path] = self
    flat.push({ title: node.title, path: node.path, folderTitle })
    const raw = bodies.get(node.id)
    const space = spaceOf(node.path)?.id
    searchEntries.push({
      path: node.path,
      title: node.title,
      description: node.description ?? '',
      folderTitle,
      ...(space ? { space } : {}),
      haystack: [node.title, node.description ?? '', toPlainText(raw?.html ?? ''), folderTitle]
        .join(' ')
        .toLowerCase(),
    })
    return self
  }

  const rootCrumbs: Crumb[] = [{ label: 'Documentation', href: ROOT_PATH }]
  const tree = (byParent.get(null) ?? []).map((n) => build(n, rootCrumbs, n.title))

  // Prev/next never crosses from one product's documentation into another's:
  // each space is its own reading order, so the spine is cut at every space
  // boundary. Within the legacy guide this is the same sequence as before.
  for (let i = 0; i < flat.length; i += 1) {
    const page = byPath[flat[i]!.path]!
    const space = spaceOf(page.path)?.id
    const prev = flat[i - 1]
    const next = flat[i + 1]
    if (prev && spaceOf(prev.path)?.id === space) page.prev = prev
    if (next && spaceOf(next.path)?.id === space) page.next = next
  }

  return { tree, byPath, foldersByPath, flat, searchEntries }
}

/** One node with its body, breadcrumb and prev/next, addressed by path or id. */
export async function getNode(
  key: { path?: string; id?: string },
  opts: TreeOpts = {},
): Promise<SerializedNode> {
  const node = key.id
    ? await maybe<DocNode>(db.from('DocNode').select('*').eq('id', key.id).maybeSingle())
    : await maybe<DocNode>(db.from('DocNode').select('*').eq('path', key.path!).maybeSingle())

  if (!node || (!opts.includeDrafts && node.status !== 'PUBLISHED')) {
    throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation page not found')
  }

  const index = await buildIndex(opts)
  const meta = index.byPath[node.path] ?? index.foldersByPath[node.path]
  // buildIndex drops a node whose ancestors are drafts; such a node is
  // unreachable in the portal and must not be readable by direct path either.
  if (!meta) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation page not found')

  const full = serialize(node, { drafts: opts.includeDrafts })
  full.breadcrumb = meta.breadcrumb ?? [{ label: 'Documentation', href: ROOT_PATH }, { label: node.title }]
  if (meta.prev) full.prev = meta.prev
  if (meta.next) full.next = meta.next
  if (meta.children) full.children = meta.children
  return full
}

/* ------------------------------------------------------------------ search */

export interface SearchHit {
  title: string
  description: string
  category: string
  slug: string
  path: string
  score: number
  excerpt: string
  kind: 'folder' | 'page'
  /** The documentation space the hit belongs to; absent for product roots. */
  space?: SpaceId
  /** Labels of the hit's ancestors, below `/docs`: where it lives in its tree. */
  location: string[]
}

export interface SearchOpts extends TreeOpts {
  /** Restrict hits to these spaces. Empty or absent searches every space. */
  spaces?: SpaceId[]
}

/**
 * Ranked substring search over title, description, keywords and body text.
 *
 * Deliberately database + in-memory scoring rather than a search engine: the
 * corpus is a single product manual. Postgres full-text is the next step if
 * ranking quality ever becomes the complaint.
 */
export async function search(query: string, limit = 20, opts: SearchOpts = {}): Promise<SearchHit[]> {
  const q = query.trim().toLowerCase()
  if (!q) return []

  const all = await loadAll()
  const index = await buildIndex(opts)
  // Only nodes the portal can actually reach are searchable.
  const reachable = new Set([...Object.keys(index.byPath), ...Object.keys(index.foldersByPath)])
  const scoped = opts.spaces?.length ? new Set<string>(opts.spaces) : null
  const visible = all.filter((n) => {
    if (!reachable.has(n.path)) return false
    if (!scoped) return true
    const space = spaceOf(n.path)?.id
    return space !== undefined && scoped.has(space)
  })
  // A hit is labelled with its owning section — the parent folder's title.
  const titleById = new Map(all.map((n) => [n.id, n.title] as const))

  const hits: SearchHit[] = []
  for (const node of visible) {
    const title = node.title.toLowerCase()
    const description = (node.description ?? '').toLowerCase()
    const keywords = JSON.stringify(node.metadata ?? {}).toLowerCase()
    const body = toPlainText(node.html ?? '')

    let score = 0
    if (title === q) score += 100
    if (title.includes(q)) score += 50
    if (title.startsWith(q)) score += 10
    if (description.includes(q)) score += 20
    if (keywords.includes(q)) score += 15
    const bodyAt = body.toLowerCase().indexOf(q)
    if (bodyAt >= 0) score += 5
    if (score === 0) continue

    hits.push({
      title: node.title,
      description: node.description ?? '',
      category: (node.parentId && titleById.get(node.parentId)) || 'Documentation',
      slug: node.slug,
      path: node.path,
      score,
      excerpt: bodyAt >= 0 ? body.slice(Math.max(0, bodyAt - 60), bodyAt + 140).trim() : body.slice(0, 160),
      kind: node.type === 'FOLDER' ? 'folder' : 'page',
      ...(spaceOf(node.path) ? { space: spaceOf(node.path)!.id } : {}),
      location: locationOf(index, node.path),
    })
  }

  return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit)
}

/** Ancestor labels of a reachable node, without the `/docs` root crumb. */
function locationOf(index: DocIndex, path: string): string[] {
  const meta = index.byPath[path] ?? index.foldersByPath[path]
  return (meta?.breadcrumb ?? []).slice(1, -1).map((crumb) => crumb.label)
}
