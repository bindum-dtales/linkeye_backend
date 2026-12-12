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
