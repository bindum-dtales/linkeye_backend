/**
 * Row shapes, previously supplied by the generated Prisma client.
 *
 * These mirror the columns in supabase-schema.sql exactly. Timestamps are
 * strings because that is what PostgREST returns; use `iso()` from db.ts
 * before turning one into a Date.
 */
export type Role = 'ADMIN' | 'EDITOR'
export type NodeType = 'FOLDER' | 'PAGE'
export type Status = 'DRAFT' | 'PUBLISHED'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export interface User {
  id: string
  email: string
  name: string
  passwordHash: string
  role: Role
  createdAt: string
  updatedAt: string
}

export interface DocNode {
  id: string
  parentId: string | null
  type: NodeType
  title: string
  slug: string
  path: string
  description: string | null
  order: number
  status: Status
  content: string | null
  html: string | null
  /**
   * Pending, unpublished edits to a PUBLISHED node. The live fields above stay
   * as the version the public reads until `publishNode` copies these across.
   * All null while `hasDraft` is false, which is the state of every node that
   * has no unpublished changes — and of every DRAFT node, whose live fields
   * are its draft because it is not public in the first place.
   */
  draftTitle: string | null
  draftDescription: string | null
  draftContent: string | null
  draftHtml: string | null
  draftMetadata: Json | null
  hasDraft: boolean
  metadata: Json | null
  version: number
  publishedAt: string | null
  authorId: string | null
  createdAt: string
  updatedAt: string
}

export interface Revision {
  id: string
  nodeId: string
  version: number
  title: string
  content: string | null
  authorId: string | null
  createdAt: string
}

export interface Media {
  id: string
  filename: string
  originalName: string
  mimeType: string
  size: number
  url: string
  alt: string | null
  uploaderId: string | null
  createdAt: string
  updatedAt: string
}

export interface ReleaseNote {
  id: string
  version: string
  slug: string
  title: string
  releasedAt: string
  content: string
  html: string
  status: Status
  publishedAt: string | null
  createdAt: string
  updatedAt: string
  /** Owning product (`supabase-migration-03`); null for a portal-wide note. */
  product: 'neo' | 'siteintel' | 'matrix' | null
  /** Version track within the product, e.g. `v1`; null when unversioned. */
  productVersion: string | null
}
