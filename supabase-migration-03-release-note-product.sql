-- Product/version organisation for release notes. Additive and re-runnable.
--
-- Run in: Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Run it BEFORE deploying the backend that reads these columns. The current
-- backend selects `*` and never writes them, so it keeps working unchanged
-- once the columns exist; the new backend needs them to be there.
--
-- Nothing is dropped, renamed or rewritten. Two nullable columns are added if
-- absent, so every existing release note keeps its values and reads exactly as
-- before (with no product, which the portal lists under "All products").
--
--   product         'neo' | 'siteintel' | 'matrix', or NULL for a portal-wide
--                   note. Checked so a typo cannot create an unlisted product.
--   productVersion  Free-form version track within the product, e.g. 'v1' or
--                   'v2' for Neo. NULL when the product is not versioned.

ALTER TABLE "ReleaseNote" ADD COLUMN IF NOT EXISTS "product"        TEXT;
ALTER TABLE "ReleaseNote" ADD COLUMN IF NOT EXISTS "productVersion" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ReleaseNote_product_check'
  ) THEN
    ALTER TABLE "ReleaseNote"
      ADD CONSTRAINT "ReleaseNote_product_check"
      CHECK ("product" IS NULL OR "product" IN ('neo', 'siteintel', 'matrix'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "ReleaseNote_product_idx" ON "ReleaseNote"("product");
