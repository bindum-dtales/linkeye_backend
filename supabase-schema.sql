-- LinkEye CMS schema for Supabase Postgres.
--
-- Generated from prisma/migrations/20260830071941_init/migration.sql, made
-- re-runnable so it is safe against a database that already holds data:
-- every object is created only if absent, and nothing is dropped or altered.
--
-- Run in: Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Afterwards, tell Prisma the migration is already applied (does not touch data):
--   npx prisma migrate resolve --applied 20260830071941_init

/* ------------------------------------------------------------------ enums */

DO $$ BEGIN
  CREATE TYPE "Role" AS ENUM ('ADMIN', 'EDITOR');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "NodeType" AS ENUM ('FOLDER', 'PAGE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "Status" AS ENUM ('DRAFT', 'PUBLISHED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

/* ----------------------------------------------------------------- tables */

CREATE TABLE IF NOT EXISTS "User" (
    "id"           TEXT NOT NULL,
    "email"        TEXT NOT NULL,
    "name"         TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role"         "Role" NOT NULL DEFAULT 'EDITOR',
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- Self-referencing tree: a node is a FOLDER or a PAGE at any depth, and
-- "path" is the materialised route, unique so it doubles as the integrity
-- constraint and the O(1) public lookup key.
CREATE TABLE IF NOT EXISTS "DocNode" (
    "id"          TEXT NOT NULL,
    "parentId"    TEXT,
    "type"        "NodeType" NOT NULL,
    "title"       TEXT NOT NULL,
    "slug"        TEXT NOT NULL,
    "path"        TEXT NOT NULL,
    "description" TEXT,
    "order"       INTEGER NOT NULL DEFAULT 0,
    "status"      "Status" NOT NULL DEFAULT 'DRAFT',
    "content"     TEXT,
    "html"        TEXT,
    -- Pending, unpublished edits to a PUBLISHED node. The live columns above
    -- stay as the version the public reads until the editor presses Publish,
    -- which copies these across and clears them. See
    -- supabase-migration-01-draft-publish.sql for applying this to a database
    -- created before the draft/publish workflow existed.
    "draftTitle"       TEXT,
    "draftDescription" TEXT,
    "draftContent"     TEXT,
    "draftHtml"        TEXT,
    -- Pending metadata rides with the same `hasDraft` flag. See
    -- supabase-migration-02-draft-metadata.sql.
    "draftMetadata"    JSONB,
    "hasDraft"         BOOLEAN NOT NULL DEFAULT false,
    "metadata"    JSONB,
    "version"     INTEGER NOT NULL DEFAULT 1,
    "publishedAt" TIMESTAMP(3),
    "authorId"    TEXT,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DocNode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Revision" (
    "id"        TEXT NOT NULL,
    "nodeId"    TEXT NOT NULL,
    "version"   INTEGER NOT NULL,
    "title"     TEXT NOT NULL,
    "content"   TEXT,
    "authorId"  TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Revision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Media" (
    "id"           TEXT NOT NULL,
    "filename"     TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType"     TEXT NOT NULL,
    "size"         INTEGER NOT NULL,
    "url"          TEXT NOT NULL,
    "alt"          TEXT,
    "uploaderId"   TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Media_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReleaseNote" (
    "id"          TEXT NOT NULL,
    "version"     TEXT NOT NULL,
    "slug"        TEXT NOT NULL,
    "title"       TEXT NOT NULL,
    "releasedAt"  TIMESTAMP(3) NOT NULL,
    "content"     TEXT NOT NULL,
    "html"        TEXT NOT NULL,
    "status"      "Status" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    "product"        TEXT,
    "productVersion" TEXT,
    CONSTRAINT "ReleaseNote_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReleaseNote_product_check" CHECK ("product" IS NULL OR "product" IN ('neo', 'siteintel', 'matrix'))
);

/* ---------------------------------------------------------------- indexes */

CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key"           ON "User"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "DocNode_path_key"         ON "DocNode"("path");
CREATE        INDEX IF NOT EXISTS "DocNode_parentId_order_idx" ON "DocNode"("parentId", "order");
CREATE        INDEX IF NOT EXISTS "DocNode_status_idx"       ON "DocNode"("status");
CREATE        INDEX IF NOT EXISTS "DocNode_hasDraft_idx"     ON "DocNode"("hasDraft") WHERE "hasDraft";
CREATE UNIQUE INDEX IF NOT EXISTS "DocNode_parentId_slug_key" ON "DocNode"("parentId", "slug");
CREATE        INDEX IF NOT EXISTS "Revision_nodeId_createdAt_idx" ON "Revision"("nodeId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "Revision_nodeId_version_key"   ON "Revision"("nodeId", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "Media_filename_key"       ON "Media"("filename");
CREATE        INDEX IF NOT EXISTS "Media_createdAt_idx"      ON "Media"("createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "ReleaseNote_slug_key"     ON "ReleaseNote"("slug");
CREATE        INDEX IF NOT EXISTS "ReleaseNote_releasedAt_idx" ON "ReleaseNote"("releasedAt");
CREATE        INDEX IF NOT EXISTS "ReleaseNote_product_idx"  ON "ReleaseNote"("product");

/* ----------------------------------------------------------- foreign keys */

DO $$ BEGIN
  ALTER TABLE "DocNode" ADD CONSTRAINT "DocNode_parentId_fkey"
    FOREIGN KEY ("parentId") REFERENCES "DocNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DocNode" ADD CONSTRAINT "DocNode_authorId_fkey"
    FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Revision" ADD CONSTRAINT "Revision_nodeId_fkey"
    FOREIGN KEY ("nodeId") REFERENCES "DocNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Revision" ADD CONSTRAINT "Revision_authorId_fkey"
    FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Media" ADD CONSTRAINT "Media_uploaderId_fkey"
    FOREIGN KEY ("uploaderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

/* --------------------------------------------------------------------- rls

These tables live in the "public" schema, which Supabase publishes over
PostgREST to anyone holding the publishable key. Enabling RLS without adding
any policy denies every anon/authenticated request, so "User"."passwordHash"
and unpublished drafts are never readable through that endpoint. The backend
connects as the database owner, which bypasses RLS, so the Express API and
Prisma are unaffected. Do not add policies unless the frontend is ever meant
to query Supabase directly, which it currently does not.                    */

ALTER TABLE "User"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DocNode"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Revision"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Media"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReleaseNote" ENABLE ROW LEVEL SECURITY;
