/**
 * Documentation spaces — the independent trees that make up the multi-product
 * portal.
 *
 * There is still one `DocNode` table and one path hierarchy. A space is simply
 * the subtree under a reserved root path:
 *
 *   /docs/neo/v1/**      Neo V1
 *   /docs/neo/v2/**      Neo V2
 *   /docs/siteintel/**   SiteIntel
 *   /docs/matrix/**      Matrix
 *   /docs/<anything>     the original Neo User Guide, left exactly where it is
 *
 * Deriving the space from the path rather than from a new column is what keeps
 * every existing URL, row and revision untouched: nothing has to be migrated
 * for the old guide to keep working, and moving a node between spaces is the
 * ordinary `move` operation.
 *
 * Mirrored by `documentation/src/config/products.ts`; keep the two in step.
 */

export type SpaceId = 'neo-guide' | 'neo-v1' | 'neo-v2' | 'siteintel' | 'matrix'
export type ProductId = 'neo' | 'siteintel' | 'matrix'

export interface Space {
  id: SpaceId
  product: ProductId
  /** Version key within the product, when the product is versioned. */
  version?: string
  /** Display label of the space, e.g. `Neo V1`. */
  label: string
  /** Root path of the space. Absent for the legacy guide, which sits at the docs root. */
  root?: string
}

export const SPACES: readonly Space[] = [
  { id: 'neo-v1', product: 'neo', version: 'v1', label: 'Neo V1', root: '/docs/neo/v1' },
  { id: 'neo-v2', product: 'neo', version: 'v2', label: 'Neo V2', root: '/docs/neo/v2' },
  { id: 'siteintel', product: 'siteintel', label: 'SiteIntel', root: '/docs/siteintel' },
  { id: 'matrix', product: 'matrix', label: 'Matrix', root: '/docs/matrix' },
  { id: 'neo-guide', product: 'neo', version: 'guide', label: 'Neo User Guide' },
]

/** Root-level slugs that belong to a product rather than to the legacy guide. */
export const PRODUCT_ROOT_SLUGS: readonly string[] = ['neo', 'siteintel', 'matrix']

/**
 * Root-level slugs no documentation node may take, because the portal routes
 * them itself. `release-notes` is served from the ReleaseNote table.
 */
export const RESERVED_ROOT_SLUGS: readonly string[] = ['release-notes']

const isUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`)

/**
 * The space a documentation path belongs to.
 *
 * `/docs/neo` itself (and anything under it outside V1/V2) is the Neo product
 * root, which belongs to no single version: it is reported as `undefined`, and
 * so is the `/docs` root.
 */
export function spaceOf(path: string): Space | undefined {
  for (const space of SPACES) if (space.root && isUnder(path, space.root)) return space
  const first = path.split('/')[2]
  if (!first || PRODUCT_ROOT_SLUGS.includes(first)) return undefined
  return SPACES.find((s) => s.id === 'neo-guide')
}

export const isSpaceId = (value: string): value is SpaceId => SPACES.some((s) => s.id === value)

/**
 * The fixed scaffolding of each product space: the folders the portal expects
 * to exist even before any content is written. `scripts/ensure-spaces.ts`
 * creates these in the database; until it has run (or while a folder is still
 * a draft), the API serves them as empty placeholders so the frontend can
 * render the navigation and its empty states. Titles and order follow the
 * "Docs Portal Restructure Brief"; only descriptions supplied with the
 * reference design are set — none are invented here.
 */
export interface SpaceScaffold {
  slug: string
  title: string
  description?: string
  children?: SpaceScaffold[]
}

export const MATRIX_GROUPS: readonly SpaceScaffold[] = [
  { slug: 'getting-started', title: 'Getting Started', description: 'Access the platform, set up authentication and learn the basics.' },
  { slug: 'navigating-the-platform', title: 'Navigating the Platform', description: 'Understand the user interface, top bar, left menu, search and platform settings.' },
  { slug: 'command-center', title: 'Command Center', description: 'Get a consolidated view of your network and operational health.' },
  { slug: 'operations', title: 'Operations' },
  { slug: 'assets', title: 'Assets' },
  { slug: 'configuration', title: 'Configuration' },
  { slug: 'security-audit', title: 'Security Audit' },
  { slug: 'network-policies', title: 'Network Policies' },
  { slug: 'connectivity', title: 'Connectivity' },
  { slug: 'agentic-netops', title: 'Agentic NetOps' },
  { slug: 'administration', title: 'Administration' },
  { slug: 'common-tasks', title: 'Common Tasks' },
  { slug: 'troubleshooting-and-faq', title: 'Troubleshooting and FAQ' },
]

/** Root-level scaffolding, under `/docs`. */
export const SPACE_SCAFFOLD: readonly SpaceScaffold[] = [
  { slug: 'neo', title: 'Neo', children: [{ slug: 'v1', title: 'V1' }, { slug: 'v2', title: 'V2' }] },
  { slug: 'siteintel', title: 'SiteIntel' },
  {
    slug: 'matrix',
    title: 'Matrix',
    description:
      'A complete guide to using LinkEye Matrix. Learn how to navigate the platform, manage operations, monitor your network, work with AI agents and perform key administrative tasks.',
    children: [...MATRIX_GROUPS],
  },
]
