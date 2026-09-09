-- Draft/publish workflow for DocNode. Additive and re-runnable.
--
-- Run in: Supabase Dashboard -> SQL Editor -> New query -> Run.
--
-- Nothing is dropped, renamed or rewritten: every column is added only if
-- absent and is nullable (or defaulted), so the 45 existing documentation rows
-- keep their current values and read exactly as before.
--
-- Column semantics after this migration:
--
--   title / description / content / html
--       The PUBLISHED version. This is what `GET /api/docs/*` serves to an
--       anonymous reader, so the public API contract is unchanged.
--
--   draftTitle / draftDescription / draftContent / draftHtml
--       Pending edits to a PUBLISHED node, visible only to a signed-in editor.
--       NULL when there is nothing pending.
--
--   hasDraft
--       True when the draft* columns hold changes that have not been published.
--       Publishing copies draft* onto the live columns and clears them.
--
-- A node whose status is still DRAFT never uses these columns: it is not public
-- at all, so its live columns are its draft.

ALTER TABLE "DocNode" ADD COLUMN IF NOT EXISTS "draftTitle"       TEXT;
ALTER TABLE "DocNode" ADD COLUMN IF NOT EXISTS "draftDescription" TEXT;
ALTER TABLE "DocNode" ADD COLUMN IF NOT EXISTS "draftContent"     TEXT;
ALTER TABLE "DocNode" ADD COLUMN IF NOT EXISTS "draftHtml"        TEXT;
ALTER TABLE "DocNode" ADD COLUMN IF NOT EXISTS "hasDraft"         BOOLEAN NOT NULL DEFAULT false;

-- Lets the admin dashboard list "everything awaiting publication" cheaply.
CREATE INDEX IF NOT EXISTS "DocNode_hasDraft_idx" ON "DocNode"("hasDraft") WHERE "hasDraft";
