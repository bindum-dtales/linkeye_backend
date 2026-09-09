/**
 * Imports the authored LinkEye documentation (`linkeye-docs/docs/**.md`) into
 * the CMS database.
 *
 * The source is GitBook-style markdown: a `README.md` is its folder's index,
 * numeric filename prefixes carry ordering, and the first `# Heading` is the
 * title. Relative `.md` links are rewritten to portal routes so the stored
 * markdown stays correct after any later re-render.
 *
 * Idempotent: nodes are matched on their route (`path`), so re-running updates
 * in place instead of duplicating. Nodes the client added by hand are left
 * alone — the importer never deletes.
 *
 *   npm run import-docs
 */
import fs from 'node:fs'
import path from 'node:path'
import { db, maybe, newId, now, one } from '../src/lib/db.ts'
import type { DocNode, User } from '../src/lib/types.ts'
import { renderMarkdown, slugify } from '../src/lib/markdown.ts'
import { hashPassword } from '../src/lib/auth.ts'

const SOURCE = path.resolve(process.env.DOCS_SOURCE_DIR ?? '../documentation/linkeye-docs/docs')
const NAV_CONFIG = process.env.DOCS_NAV_CONFIG
  ? path.resolve(process.env.DOCS_NAV_CONFIG)
  : null

const INDEX_FILE = 'README.md'
const ROOT_META = new Set(['README.md', 'SUMMARY.md'])
const LEDE_MAX = 260

/* ------------------------------------------------------------- source parse */

/** `03-getting-started` -> `{ order: 3, slug: 'getting-started' }`. */
function parseSegment(base: string): { order: number; slug: string } {
  const m = /^(\d+)[-_](.+)$/.exec(base)
  return m ? { order: Number(m[1]), slug: m[2]! } : { order: 999, slug: base }
}

/**
 * Splits `---\nkey: value\n---\nbody`. Deliberately a flat key/value reader
 * rather than a YAML dependency — the authored corpus carries no frontmatter,
 * and this covers the simple keys an editor is likely to add later.
 */
function splitFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw)
  if (!m) return { meta: {}, body: raw }
  const meta: Record<string, string> = {}
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim())
    if (kv) meta[kv[1]!] = kv[2]!.replace(/^['"]|['"]$/g, '')
  }
  return { meta, body: m[2]! }
}

/**
 * Peels the `# Title` and its opening paragraph off a document: the portal
 * shell renders both itself, so leaving them in the body prints them twice.
 * Only a genuinely standalone paragraph is promoted — a list, table, quote or
 * a line ending in a colon introduces the block below it and must stay put.
 */
function splitLede(raw: string): { title?: string; description?: string; body: string } {
  let lines = raw.split(/\r?\n/)
  const dropBlank = () => { while (lines.length && !lines[0]!.trim()) lines.shift() }

  dropBlank()
  let title: string | undefined
  const h1 = lines.length ? /^#\s+(.+?)\s*$/.exec(lines[0]!) : null
  if (h1) { title = h1[1]!.trim(); lines.shift() }

  dropBlank()
  let description: string | undefined
  const paragraph: string[] = []
  let end = 0
  while (end < lines.length && lines[end]!.trim()) { paragraph.push(lines[end]!.trim()); end += 1 }

  if (paragraph.length && !/^([-*+>|#]|\d+[.)]\s)/.test(paragraph[0]!)) {
    const text = paragraph.join(' ')
    if (!/[[\]`|]/.test(text) && !text.endsWith(':') && text.length <= LEDE_MAX) {
      description = text
      lines = lines.slice(end)
    }
  }
  return { title, description, body: lines.join('\n').trim() }
}

/** Drops a hand-written "In this chapter" list — the folder page renders its own. */
function stripContentsSection(body: string): string {
  const out: string[] = []
  let skipping = false
  for (const line of body.split('\n')) {
    if (/^##\s+/.test(line)) skipping = /^##\s+In this (chapter|part|section)\b/i.test(line)
    if (!skipping) out.push(line)
  }
  return out.join('\n').trim()
}

/** Reads display labels and top-level ordering out of the portal's nav.config.ts. */
function readNavConfig(): { labels: Record<string, string>; order: string[]; descriptions: Record<string, string> } {
  const empty = { labels: {}, order: [], descriptions: {} }
  if (!NAV_CONFIG || !fs.existsSync(NAV_CONFIG)) return empty
  const src = fs.readFileSync(NAV_CONFIG, 'utf8')

  const record = (name: string): Record<string, string> => {
    const block = new RegExp(`${name}[^=]*=\\s*{([\\s\\S]*?)\\n}`).exec(src)
    const out: Record<string, string> = {}
    for (const line of block?.[1]?.split('\n') ?? []) {
      const m = /['"]([^'"]+)['"]\s*:\s*['"]([\s\S]*?)['"]\s*,?\s*$/.exec(line.trim())
      if (m) out[m[1]!] = m[2]!
    }
    return out
  }

  const orderBlock = /folderOrder[^=]*=\s*\[([\s\S]*?)\]/.exec(src)
  return {
    labels: record('folderLabels'),
    order: orderBlock ? [...orderBlock[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!) : [],
    descriptions: record('folderDescriptions'),
  }
}

/* ------------------------------------------------------------- tree walking */

interface Entry {
  file: string
  type: 'FOLDER' | 'PAGE'
  slug: string
  routePath: string
  parentPath: string | null
  title: string
  description?: string
  order: number
  markdown: string
  metadata: Record<string, string>
}

const nav = readNavConfig()
const entries: Entry[] = []
/** Absolute source file -> the route that renders it, for link rewriting. */
const fileRoutes = new Map<string, string>()

function titleCase(slug: string): string {
  return slug.split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

function walkFolder(dir: string, dirName: string, parentPath: string | null, depth: number): void {
  const { order: nameOrder, slug } = parseSegment(dirName)
  const routePath = `${parentPath ?? '/docs'}/${slug}`

  let title = nav.labels[slug] ?? titleCase(slug)
  let description = nav.descriptions[slug]
  let markdown = ''
  let metadata: Record<string, string> = {}

  const indexFile = path.join(dir, INDEX_FILE)
  if (fs.existsSync(indexFile)) {
    const { meta, body } = splitFrontmatter(fs.readFileSync(indexFile, 'utf8'))
    const lede = splitLede(body)
    metadata = meta
    if (!nav.labels[slug]) title = meta.title ?? lede.title ?? title
    description = meta.description ?? lede.description ?? description
    markdown = stripContentsSection(lede.body)
    fileRoutes.set(indexFile, routePath)
  }

  // Top level takes its order from nav.config.ts; below that, filename prefixes.
  const navIndex = nav.order.indexOf(slug)
  const order = depth === 0 && navIndex !== -1 ? navIndex : nameOrder

  entries.push({
    file: indexFile, type: 'FOLDER', slug, routePath, parentPath,
    title, ...(description ? { description } : {}), order, markdown, metadata,
  })

  for (const child of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (child.name.startsWith('.') || child.name === INDEX_FILE) continue
    const full = path.join(dir, child.name)
    if (child.isDirectory()) { walkFolder(full, child.name, routePath, depth + 1); continue }
    if (!child.name.endsWith('.md')) continue
    walkPage(full, child.name, routePath)
  }
}

function walkPage(file: string, fileName: string, parentPath: string): void {
  const { order, slug } = parseSegment(fileName.replace(/\.md$/, ''))
  const { meta, body } = splitFrontmatter(fs.readFileSync(file, 'utf8'))
  const lede = splitLede(body)
  const routePath = `${parentPath}/${slug}`
  fileRoutes.set(file, routePath)

  const description = meta.description ?? lede.description
  entries.push({
    file, type: 'PAGE', slug, routePath, parentPath,
    title: meta.title ?? lede.title ?? titleCase(slug),
    ...(description ? { description } : {}),
    order: meta.order ? Number(meta.order) : order,
    markdown: lede.body,
    metadata: meta,
  })
}

/** `[text](../other/page.md#anchor)` -> `[text](/docs/other/page#anchor)`. */
function rewriteLinks(markdown: string, dir: string): { markdown: string; broken: string[] } {
  const broken: string[] = []
  const out = markdown.replace(/\]\(([^)\s]+)(\s+"[^"]*")?\)/g, (whole, href: string, title = '') => {
    if (/^[a-z]+:/i.test(href) || href.startsWith('/') || href.startsWith('#')) return whole
    const [target, hash] = href.split('#')
    if (!/\.md$/i.test(target ?? '')) return whole

    const absolute = path.resolve(dir, decodeURIComponent(target!))
    const route = fileRoutes.get(absolute)
    if (!route) { broken.push(`${path.relative(SOURCE, dir)} -> ${href}`); return whole }
    return `](${route}${hash ? '#' + hash : ''}${title})`
  })
  return { markdown: out, broken }
}

/* -------------------------------------------------------------------- main */

async function main(): Promise<void> {
  if (!fs.existsSync(SOURCE)) {
    throw new Error(`Documentation source not found: ${SOURCE} (set DOCS_SOURCE_DIR)`)
  }

  // The importer stamps an author so revisions have one; reuse or create the admin.
  const email = (process.env.ADMIN_EMAIL ?? 'admin@linkeye.local').toLowerCase()
  const existingAuthor = await maybe<User>(db.from('User').select('*').eq('email', email).maybeSingle())
  const author =
    existingAuthor ??
    (await one<User>(
      db
        .from('User')
        .insert({
          id: newId(),
          email,
          name: process.env.ADMIN_NAME ?? 'LinkEye Admin',
          passwordHash: await hashPassword(process.env.ADMIN_PASSWORD ?? 'change-me'),
          role: 'ADMIN',
          createdAt: now(),
          updatedAt: now(),
        })
        .select('*')
        .single(),
    ))

  for (const name of ROOT_META) {
    const file = path.join(SOURCE, name)
    if (fs.existsSync(file)) fileRoutes.set(file, '/docs') // links to the guide front matter land on the home
  }

  for (const dir of fs.readdirSync(SOURCE, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    walkFolder(path.join(SOURCE, dir.name), dir.name, null, 0)
  }

  const broken: string[] = []
  for (const entry of entries) {
    const rewritten = rewriteLinks(entry.markdown, path.dirname(entry.file))
    entry.markdown = rewritten.markdown
    broken.push(...rewritten.broken)
  }
  if (broken.length) console.warn(`⚠ ${broken.length} unresolved internal link(s):\n  ${broken.join('\n  ')}`)

  // Parents before children: `path` is derived from the parent's, and the
  // parent row must exist before a child can reference its id.
  entries.sort((a, b) => a.routePath.split('/').length - b.routePath.split('/').length)

  const idByPath = new Map<string, string>()
  let created = 0
  let updated = 0

  for (const entry of entries) {
    const parentId = entry.parentPath ? (idByPath.get(entry.parentPath) ?? null) : null
    const html = entry.markdown ? renderMarkdown(entry.markdown) : null
    const existing = await maybe<DocNode>(
      db.from('DocNode').select('*').eq('path', entry.routePath).maybeSingle(),
    )

    const common = {
      type: entry.type,
      title: entry.title,
      slug: entry.slug,
      description: entry.description ?? null,
      order: entry.order,
      content: entry.markdown || null,
      html,
      metadata: entry.metadata,
      status: 'PUBLISHED' as const,
    }

    const stamp = now()
    const node = existing
      ? await one<DocNode>(
          db
            .from('DocNode')
            .update({
              ...common,
              // A re-import that genuinely changes the body counts as a new version.
              ...(existing.content !== common.content ? { version: existing.version + 1 } : {}),
              publishedAt: existing.publishedAt ?? stamp,
              updatedAt: stamp,
            })
            .eq('id', existing.id)
            .select('*')
            .single(),
        )
      : await one<DocNode>(
          db
            .from('DocNode')
            .insert({
              ...common,
              id: newId(),
              parentId,
              path: entry.routePath,
              version: 1,
              publishedAt: stamp,
              authorId: author.id,
              createdAt: stamp,
              updatedAt: stamp,
            })
            .select('*')
            .single(),
        )

    existing ? (updated += 1) : (created += 1)
    idByPath.set(entry.routePath, node.id)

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
            authorId: author.id,
            createdAt: now(),
          },
          { onConflict: 'nodeId,version', ignoreDuplicates: true },
        )
        .select('id')
        .maybeSingle(),
    )
  }

  console.log(`✔ Imported ${entries.length} nodes from ${SOURCE} (${created} created, ${updated} updated)`)
  console.log(`  admin: ${author.email}`)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
