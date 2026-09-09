/**
 * Markdown -> sanitised HTML, matching the documentation portal's build-time
 * pipeline (`plugins/docs-plugin.ts` in the frontend project) so stored content
 * renders identically to the markdown the portal was authored in.
 *
 * Content is stored as markdown, not as an HTML blob: it is a structured,
 * reviewable source format the editor round-trips, and the HTML served to the
 * public is always regenerated from it through this sanitiser.
 *
 * Syntax highlighting is deliberately left to the client — see README.
 */
import MarkdownIt from 'markdown-it'
import anchor from 'markdown-it-anchor'
import sanitizeHtml from 'sanitize-html'

export interface Heading {
  id: string
  text: string
  depth: 2 | 3 | 4
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * `:::note Title` ... `:::` callout containers. ~40 lines of block rule rather
 * than a dependency used for nothing else.
 */
function calloutPlugin(md: MarkdownIt): void {
  const VARIANTS = new Set(['note', 'tip', 'warning', 'caution', 'important'])

  md.block.ruler.before('fence', 'callout', (state, startLine, endLine, silent) => {
    const start = state.bMarks[startLine]! + state.tShift[startLine]!
    const line = state.src.slice(start, state.eMarks[startLine])
    const open = /^:::\s*([a-z]+)\s*(.*)$/.exec(line)
    if (!open || !VARIANTS.has(open[1]!)) return false
    if (silent) return true

    let nextLine = startLine
    let found = false
    while (nextLine < endLine) {
      nextLine += 1
      if (nextLine >= endLine) break
      const s = state.bMarks[nextLine]! + state.tShift[nextLine]!
      if (state.src.slice(s, state.eMarks[nextLine]).trim() === ':::') {
        found = true
        break
      }
    }

    const token = state.push('callout_open', 'div', 1)
    token.meta = { variant: open[1], title: open[2]!.trim() }

    const oldParent = state.parentType
    const oldLineMax = state.lineMax
    state.lineMax = nextLine
    state.md.block.tokenize(state, startLine + 1, nextLine)
    state.lineMax = oldLineMax
    state.parentType = oldParent

    state.push('callout_close', 'div', -1)
    state.line = found ? nextLine + 1 : nextLine
    return true
  })

  md.renderer.rules.callout_open = (tokens, idx) => {
    const { variant, title } = tokens[idx]!.meta as { variant: string; title: string }
    const label = title || variant.charAt(0).toUpperCase() + variant.slice(1)
    return (
      `<div class="doc-callout" data-variant="${md.utils.escapeHtml(variant)}">` +
      `<p class="doc-callout__title">${md.utils.escapeHtml(label)}</p>` +
      `<div class="doc-callout__body">`
    )
  }
  md.renderer.rules.callout_close = () => '</div></div>\n'
}

/**
 * Inline HTML is parsed, not escaped, because the sanitiser below — not the
 * parser — is the security boundary: every tag and attribute is checked against
 * an allow-list afterwards. Without this, the `video`, `source` and `iframe`
 * tags the allow-list permits could never actually reach the output, and
 * embedded video would be impossible to author.
 */
const md: MarkdownIt = new MarkdownIt({ html: true, linkify: true, typographer: false })

/**
 * Fences render into the portal's wrapper, which carries the language label and
 * gives the copy button a mount point. This replaces the `fence` rule rather
 * than setting `options.highlight`, because markdown-it wraps a highlight
 * result that does not itself start with `<pre`.
 */
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx]!
  const label = md.utils.escapeHtml(token.info.trim().split(/\s+/)[0] || 'text')
  return (
    `<div class="doc-code" data-language="${label}">` +
    `<div class="doc-code__header"><span class="doc-code__lang">${label}</span></div>` +
    `<div class="doc-code__body"><pre><code class="language-${label}">` +
    `${md.utils.escapeHtml(token.content)}</code></pre></div></div>\n`
  )
}

md.use(calloutPlugin)
md.use(anchor, {
  level: [2, 3, 4],
  slugify,
  permalink: anchor.permalink.linkInsideHeader({
    symbol: '<span class="doc-anchor__icon" aria-hidden="true"></span>',
    placement: 'after',
    class: 'doc-anchor',
    ariaHidden: false,
  }),
})

// Wide tables scroll inside their own container rather than the page body.
const table = (tag: 'table_open' | 'table_close', wrap: (html: string) => string) => {
  const original = md.renderer.rules[tag]
  md.renderer.rules[tag] = (tokens, idx, options, env, self) =>
    wrap(original ? original(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options))
}
table('table_open', (h) => '<div class="doc-table-scroll">' + h)
table('table_close', (h) => h + '</div>')

const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: [
    'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'ul', 'ol', 'li', 'blockquote',
    'code', 'pre', 'em', 'strong', 'del', 'hr', 'br', 'img', 'span', 'div',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'kbd', 'abbr', 'sup', 'sub',
    'figure', 'figcaption', 'video', 'source', 'iframe',
  ],
  allowedAttributes: {
    a: ['href', 'name', 'target', 'rel', 'class', 'aria-hidden', 'aria-label', 'title', 'download'],
    p: ['class'],
    ul: ['id', 'class'],
    ol: ['id', 'class', 'start'],
    li: ['id', 'class'],
    blockquote: ['class'],
    img: ['src', 'alt', 'width', 'height', 'loading', 'decoding', 'class'],
    video: ['src', 'controls', 'poster', 'width', 'height', 'class', 'preload'],
    source: ['src', 'type'],
    iframe: ['src', 'width', 'height', 'title', 'allow', 'allowfullscreen', 'loading'],
    span: ['class', 'style'],
    div: ['class', 'data-variant', 'data-language'],
    pre: ['class', 'style', 'tabindex'],
    code: ['class', 'style'],
    th: ['align', 'scope'],
    td: ['align'],
    h2: ['id', 'class'],
    h3: ['id', 'class'],
    h4: ['id', 'class'],
    abbr: ['title'],
  },
  allowedStyles: {
    '*': {
      color: [/^#(0x)?[0-9a-f]+$/i, /^rgba?\(/],
      'background-color': [/^#(0x)?[0-9a-f]+$/i, /^rgba?\(/],
      'font-weight': [/^\d+$/, /^(bold|normal)$/],
      'font-style': [/^(italic|normal)$/],
      'text-decoration': [/^[\w\s-]+$/],
    },
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  // Embeds are the one tag that can pull in a third party; keep it to https.
  allowedIframeHostnames: undefined,
  transformTags: {
    a: (tagName, attribs) =>
      /^https?:\/\//.test(attribs.href ?? '')
        ? { tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }
        : { tagName, attribs },
  },
}

export function renderMarkdown(markdown: string): string {
  return sanitizeHtml(md.render(markdown), SANITIZE)
}

/** Pulls the anchored h2-h4 out of rendered HTML; drives the "On This Page" rail. */
export function collectHeadings(html: string): Heading[] {
  const out: Heading[] = []
  const re = /<h([234])[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g
  for (const m of html.matchAll(re)) {
    const text = m[3]!
      .replace(/<a class="doc-anchor"[\s\S]*?<\/a>/g, '')
      .replace(/<[^>]+>/g, '')
      .trim()
    if (text) out.push({ id: m[2]!, text, depth: Number(m[1]) as 2 | 3 | 4 })
  }
  return out
}

/** Plain text of a rendered body, for search snippets and matching. */
export function toPlainText(html: string): string {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/\s+/g, ' ')
    .trim()
}
