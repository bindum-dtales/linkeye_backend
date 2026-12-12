/**
 * Creates the multi-product documentation spaces in the CMS, idempotently.
 *
 *   npm run ensure-spaces              # create whatever is missing, published
 *   npm run ensure-spaces -- --dry-run # report only, write nothing
 *
 * Creates, only where absent:
 *
 *   /docs/neo, /docs/neo/v1, /docs/neo/v2      Neo and its two version spaces
 *   /docs/siteintel                            SiteIntel placeholder
 *   /docs/matrix + its 13 navigation groups    Matrix, in the brief's order
 *
 * It never updates, moves, renames, reorders or deletes an existing node, and
 * it never touches the existing Neo User Guide folders at the docs root. A
 * node that already exists at one of these paths — published or not — is left
 * exactly as it is, so re-running is always safe.
 *
 * Group titles and order follow the "Docs Portal Restructure Brief". Only the
 * three descriptions that were supplied with the reference design are set;
 * the rest are left empty for editors to fill rather than invented here.
 */
import { db, maybe } from '../src/lib/db.ts'
import type { DocNode } from '../src/lib/types.ts'
import { createNode, publishNode } from '../src/services/docs.ts'

interface Spec {
  slug: string
  title: string
  description?: string
  children?: Spec[]
}

const SPACES: Spec[] = [
  {
    slug: 'neo',
    title: 'Neo',
    children: [
      { slug: 'v1', title: 'V1' },
      { slug: 'v2', title: 'V2' },
    ],
  },
  { slug: 'siteintel', title: 'SiteIntel' },
  {
    slug: 'matrix',
    title: 'Matrix',
    description:
      'A complete guide to using LinkEye Matrix. Learn how to navigate the platform, manage operations, monitor your network, work with AI agents and perform key administrative tasks.',
    children: [
      {
        slug: 'getting-started',
        title: 'Getting Started',
        description: 'Access the platform, set up authentication and learn the basics.',
      },
      {
        slug: 'navigating-the-platform',
        title: 'Navigating the Platform',
        description: 'Understand the user interface, top bar, left menu, search and platform settings.',
      },
      {
        slug: 'command-center',
        title: 'Command Center',
        description: 'Get a consolidated view of your network and operational health.',
      },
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
    ],
  },
]

const dryRun = process.argv.includes('--dry-run')
let createdCount = 0

async function ensure(spec: Spec, parent: DocNode | null, parentPath: string): Promise<void> {
  const path = `${parentPath}/${spec.slug}`
  let node = await maybe<DocNode>(db.from('DocNode').select('*').eq('path', path).maybeSingle())

  if (node) {
    if (node.type !== 'FOLDER') {
      throw new Error(`${path} exists but is a page, not a folder — resolve this in the CMS first`)
    }
    console.log(`  exists   ${path}${node.status === 'PUBLISHED' ? '' : '  (draft — left as is)'}`)
  } else if (dryRun) {
    console.log(`  missing  ${path}`)
    createdCount += 1
  } else {
    node = await createNode({
      type: 'FOLDER',
      parentId: parent?.id ?? null,
      title: spec.title,
      slug: spec.slug,
      description: spec.description ?? null,
    })
    if (node.path !== path) {
      throw new Error(`Expected ${path} but the CMS assigned ${node.path}; a sibling may already use that slug`)
    }
    node = await publishNode(node.id)
    console.log(`  created  ${path}`)
    createdCount += 1
  }

  for (const child of spec.children ?? []) await ensure(child, node, path)
}

console.log(dryRun ? 'Dry run — nothing will be written.' : 'Ensuring documentation spaces…')
for (const space of SPACES) await ensure(space, null, '/docs')
console.log(`${dryRun ? 'Would create' : 'Created'} ${createdCount} node(s).`)
