# LinkEye Documentation Backend

REST API and CMS behind the LinkEye documentation portal. Lets a non-technical
client build and publish the whole documentation tree — folders, nested
subsections, pages, media and release notes — without touching code.

Node 22+ · Express 5 · TypeScript · PostgreSQL · Prisma.

---

## Setup

```bash
npm install
cp .env.example .env          # fill in DATABASE_URL and JWT_SECRET
npm run prisma:migrate        # creates the schema
npm run import-docs           # loads the real linkeye-docs content + admin user
npm run dev                   # http://localhost:4000
```

Verify: `curl localhost:4000/health` → `{"success":true,"data":{"status":"ok","environment":...,"database":"ok"}}`
(503 with `"database":"unavailable"` when Supabase is unreachable). `GET /api/health` is kept
unchanged: process liveness only, no database check.

### Commands

| Command | What it does |
|---|---|
| `npm run dev` | Watch-mode dev server |
| `npm run build` | Type-check and compile to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Types only, no emit |
| `npm run prisma:migrate` | Create/apply a dev migration |
| `npm run prisma:deploy` | Apply pending migrations (production) |
| `npm run prisma:generate` | Regenerate the Prisma client |
| `npm run import-docs` | Import `linkeye-docs/docs` into the database |
| `npm run create-admin` | Create or reset the admin from `ADMIN_*` env vars |
| `npm test` | End-to-end API suite against a live server |

### Environment

See `.env.example`. `.env` is git-ignored and must never be committed.

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase key (secret; bypasses RLS, never exposed to the browser) |
| `JWT_SECRET` | Token signing key, 16+ characters (required) |
| `JWT_EXPIRES_IN` | Token lifetime, default `12h` |
| `PORT` / `NODE_ENV` | Server port and mode |
| `FRONTEND_URL` | CORS allow-list, comma-separated for several origins. A `.suffix` entry matches any https subdomain — see [Cloudflare Tunnel](#cloudflare-tunnel) |
| `UPLOAD_DIR` / `UPLOAD_BASE_URL` | Where media is written, and the URL it is served from |
| `MAX_UPLOAD_MB` | Per-file upload ceiling |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | Seed admin for import/create-admin |
| `DOCS_SOURCE_DIR` / `DOCS_NAV_CONFIG` | Import inputs (portal's markdown and nav config) |

---

## Cloudflare Tunnel

The app is served over a tunnel without code changes: both the frontend's API
base and the backend's CORS allow-list are environment-driven, and Express
already runs `app.set('trust proxy', 1)` so `req.secure`, `req.ip` and the rate
limiter read Cloudflare's `X-Forwarded-*` headers instead of the tunnel's own
address.

### Quick tunnels (two hostnames, throwaway)

```bash
cloudflared tunnel --url http://localhost:5174   # frontend
cloudflared tunnel --url http://localhost:4000   # backend/API
```

Each command prints a fresh random `https://<random>.trycloudflare.com`. Point
the frontend at the API's hostname and let the backend accept the frontend's:

```bash
# documentation/.env
VITE_API_URL=https://<api-random>.trycloudflare.com

# linkeye_back/.env
FRONTEND_URL="http://localhost:5173,http://localhost:5174,.trycloudflare.com"
UPLOAD_BASE_URL="https://<api-random>.trycloudflare.com/uploads"
```

Restart both dev servers afterwards — Vite inlines `VITE_API_URL` at build time,
and the backend validates its environment once at boot.

The `.trycloudflare.com` entry is a suffix match, used because a quick tunnel
mints a new hostname on every restart so no exact origin would survive a reload.
It trusts *every* tunnel on that domain, including other people's, so it belongs
in local development only. Vite's `allowedHosts` in `vite.config.ts` already
carries the same entry for the same reason.

### Named tunnels (two hostnames, production-style)

Route two hostnames to the two local ports — for example `docs.example.com` to
`localhost:5174` and `api.example.com` to `localhost:4000` — in
`~/.cloudflared/config.yml`:

```yaml
tunnel: <TUNNEL-UUID>
credentials-file: /path/to/<TUNNEL-UUID>.json
ingress:
  - hostname: docs.example.com
    service: http://localhost:5174
  - hostname: api.example.com
    service: http://localhost:4000
  - service: http_status:404
```

Then name the origins exactly, with no suffix wildcard:

```bash
# documentation/.env
VITE_API_URL=https://api.example.com

# linkeye_back/.env
FRONTEND_URL="https://docs.example.com"
UPLOAD_BASE_URL="https://api.example.com/uploads"
```

For a real deployment, serve the frontend's `npm run build` output rather than
the Vite dev server, and set `NODE_ENV=production` on the backend.

### Notes

- **CORS is never wildcarded.** `credentials: true` is set, so `*` would be
  rejected by browsers anyway; an origin that is not on the list gets a normal
  response with no `Access-Control-Allow-Origin` header and the browser blocks
  it. Preflights are handled by the same middleware for every method.
- **Auth works unchanged.** The admin UI sends `Authorization: Bearer <token>`
  from `localStorage`, which is origin-independent. The login cookie the backend
  also issues is upgraded to `SameSite=None; Secure` on HTTPS requests, since a
  `Lax` cookie is never sent between two different tunnel hostnames; plain local
  HTTP keeps `Lax`.
- **`UPLOAD_BASE_URL` matters.** It is baked into each media row's `url` when
  the file is uploaded. Left at `localhost`, images uploaded through the tunnel
  resolve to the viewer's own machine and break. Rows written before the change
  keep their old absolute URL.
- **Nothing binds to loopback.** Express listens on all interfaces, and
  `vite.config.ts` sets `server.host: true`, so `cloudflared` reaches both.

---

## Data model

One self-referencing `DocNode` table holds the entire tree. A node is a
`FOLDER` or a `PAGE`, and either can sit at any depth — nesting is not capped
at "folder → subcategory → page":

```
DocNode (FOLDER)
 └── DocNode (FOLDER)
      └── DocNode (FOLDER)
           └── DocNode (PAGE)
```

`path` is the materialised route (`/docs/part-i-home/agentic-netops/rca-agent-internet`),
unique in the database, and rewritten across the whole subtree on rename or
move. `slug` is unique among siblings. `order` is dense (`0..n-1`) within each
parent, so ordering is total and deterministic.

Supporting tables: `User`, `Media`, `ReleaseNote`, `Revision` (a snapshot per
content version).

### Content format

Page content is stored as **markdown** and rendered server-side to sanitised
HTML on every write. Both are returned: `content` for the editor, `html` for
the portal. Markdown is the structured, reviewable source — it round-trips
losslessly through an editor, diffs cleanly in revisions, and is never trusted
as HTML (everything is re-rendered through the sanitiser, so a stored blob can
never inject markup).

Supported: headings, paragraphs, bold, italic, links, ordered and unordered
lists, images, video, code blocks, tables, callouts (`:::note … :::`,
also `tip`/`warning`/`caution`/`important`), embeds and download links.

Inline HTML in the markdown is parsed rather than escaped — otherwise the
`<video>`, `<source>` and `<iframe>` tags needed for embedded media could never
reach the output. The **sanitiser, not the parser, is the security boundary**:
every tag and attribute is checked against an allow-list afterwards, so
`<script>`, event handlers and non-http(s) URLs are stripped. `test/api.test.ts`
asserts both halves of that.

Rendering matches the portal's build-time pipeline: heading anchors, a
`doc-table-scroll` wrapper on tables, `doc-code` wrappers on fences, `doc-callout`
markup, and external links forced to `target=_blank rel=noopener`. Code blocks
are emitted with a `language-*` class and highlighted on the client — no
highlighter runs on the server.

---

## Responses

Every response uses one envelope.

```jsonc
// success
{ "success": true, "data": { } }

// failure
{ "success": false, "error": { "code": "DOCUMENT_NOT_FOUND", "message": "Documentation page not found" } }
```

Validation failures add `error.details` (`[{ path, message }]`). Stack traces
are never returned; in production the 500 message is a fixed string.

Common codes: `UNAUTHORIZED`, `FORBIDDEN`, `VALIDATION_ERROR`,
`DOCUMENT_NOT_FOUND`, `PARENT_NOT_FOUND`, `INVALID_PARENT`, `INVALID_MOVE`,
`INVALID_REORDER`, `MEDIA_NOT_FOUND`, `RELEASE_NOTE_NOT_FOUND`,
`UNSUPPORTED_MEDIA_TYPE`, `FILE_TOO_LARGE`, `DUPLICATE_ENTRY`, `RATE_LIMITED`,
`ROUTE_NOT_FOUND`, `INTERNAL_ERROR`.

---

## Authentication

JWT. Login returns the token in the body **and** sets it as an httpOnly
cookie, so a browser admin app needs no token handling while API clients can
use `Authorization: Bearer <token>`.

```http
POST /api/auth/login      { "email": "...", "password": "..." }
POST /api/auth/logout
GET  /api/auth/me         → { id, email, name, role, createdAt }
```

Login is rate-limited to 10 attempts per 15 minutes per IP and gives the same
error for an unknown email as for a wrong password. Passwords are bcrypt
hashes (cost 12) and are never returned by any endpoint.

Every write endpoint requires a token. Read endpoints are public but only
serve **published** content; the same read endpoints return drafts as well when
called with a valid token, which is what makes preview work.

```bash
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@linkeye.local","password":"..."}' | jq -r .data.token)
curl -H "Authorization: Bearer $TOKEN" localhost:4000/api/docs/tree
```

---

## Documentation API

| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/docs` | – | Flat list. Filters: `?parentId=`, `?root=true`, `?type=FOLDER\|PAGE`, `?status=` |
| `GET` | `/api/docs/tree` | – | Nested tree with breadcrumbs |
| `GET` | `/api/docs/index` | – | Tree + `byPath` + `foldersByPath` + `flat` + `searchEntries` in one call |
| `GET` | `/api/docs/:slug` | – | A page or folder by route path (`/api/docs/part-i-home/overview`) |
| `GET` | `/api/docs/id/:id` | – | Same, by id |
| `GET` | `/api/docs/id/:id/revisions` | ✔ | Version history |
| `POST` | `/api/docs` | ✔ | Create a folder or page |
| `PUT` | `/api/docs/:id` | ✔ | Update title, slug, description, content, metadata, status |
| `DELETE` | `/api/docs/:id` | ✔ | Delete a node and its subtree |
| `POST` | `/api/docs/:id/publish` | ✔ | Publish |
| `POST` | `/api/docs/:id/unpublish` | ✔ | Back to draft |
| `POST` | `/api/docs/:id/move` | ✔ | Reparent and/or position |
| `POST` | `/api/docs/reorder` | ✔ | Set sibling order |

`GET /api/docs/:slug` accepts a full route path; a single segment also resolves
as a plain slug, so both `/api/docs/overview` and `/api/docs/part-i-home/overview`
work for a uniquely-named page.

**Create a nested page**

```http
POST /api/docs
{
  "type": "PAGE",
  "parentId": "clx…",            // omit or null for a root-level node
  "title": "Alert Configuration",
  "slug": "alert-configuration",  // optional; derived from the title, deduped per parent
  "description": "How alerts are routed.",
  "content": "## Overview\n\nAlerts are grouped by **severity**.",
  "status": "DRAFT"
}
```

New nodes are appended to the end of their parent and default to `DRAFT`.

**Response** (`serialize`d node)

```jsonc
{
  "success": true,
  "data": {
    "id": "clx…",
    "kind": "page",                 // or "folder"
    "parentId": "clx…",
    "slug": "alert-configuration",
    "path": "/docs/part-iii-settings/alert-configuration",
    "title": "Alert Configuration",
    "description": "How alerts are routed.",
    "order": 5,
    "status": "DRAFT",
    "version": 1,
    "metadata": null,
    "publishedAt": null,
    "createdAt": "2026-08-30T07:20:11.004Z",
    "updatedAt": "2026-08-30T07:20:11.004Z",
    "headings": [{ "id": "overview", "text": "Overview", "depth": 2 }],
    "content": "## Overview\n\n…",
    "html": "<h2 id=\"overview\">Overview…",
    "breadcrumb": [{ "label": "Documentation", "href": "/docs" }, { "label": "Alert Configuration" }],
    "prev": { "title": "…", "path": "/docs/…", "folderTitle": "Part III — Settings" },
    "next": { "title": "…", "path": "/docs/…", "folderTitle": "Part III — Settings" }
  }
}
```

Tree and index responses omit `content`/`html` and add `children` to folders,
keeping navigation payloads small; fetch a node by path or id for the body.

**Move** — `POST /api/docs/:id/move` `{ "parentId": "clx…" | null, "order": 0 }`.
The subtree's paths are rewritten, the slug is de-duplicated against its new
siblings, and both the old and new parents are renumbered. Moving a folder into
its own subtree is rejected with `INVALID_MOVE`.

**Reorder** — `POST /api/docs/reorder` `{ "parentId": "clx…" | null, "ids": ["a","b","c"] }`.
Ids must be children of that parent; any sibling left out keeps its relative
position at the end.

**Publishing** — a node is only public once it *and* every ancestor is
published, so a draft folder hides its whole subtree from the portal.

**Revisions** — every content change bumps `version` and snapshots the previous
body into `Revision`.

---

## Product spaces

Each product's documentation is the subtree under a reserved root (see
`src/lib/spaces.ts`): `neo-v1` → `/docs/neo/v1`, `neo-v2` → `/docs/neo/v2`,
`siteintel` → `/docs/siteintel`, `matrix` → `/docs/matrix`; everything else at
the docs root is the legacy Neo User Guide (`neo-guide`).

```
GET /api/spaces            every space with pageCount / empty / placeholder
GET /api/spaces/:space     { space, root, tree, byPath, foldersByPath, flat, searchEntries, empty }
```

A space response contains nothing from any other space; prev/next never
crosses a space boundary; `GET /api/search?space=matrix` scopes search the same
way. Folders the portal expects (`SPACE_SCAFFOLD`, including the 13 Matrix
groups in order) that are not in the database yet — or not yet published — are
returned as empty folders with `placeholder: true` and `id: "placeholder:<path>"`,
also via `GET /api/docs/<path>`. They are never written to the database;
`npm run ensure-spaces` creates the real folders.

## Search

```http
GET /api/search?q=authentication&limit=20
```

Ranked over title (exact > substring > prefix), description, metadata keywords
and body text. Returns `{ query, count, results }`, each result carrying
`title`, `description`, `category` (the owning section), `slug`, `path`,
`score` and a text `excerpt` around the match. Published-only unless
authenticated.

Deliberately plain SQL + in-memory scoring — the corpus is one product manual.
Postgres full-text search is the next step if ranking quality becomes the
complaint; no external search service is needed.

---

## Media

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/media?type=image&take=50&skip=0` | Browse the library for reuse |
| `POST` | `/api/media` | Upload (`multipart/form-data`: `file`, optional `alt`) |
| `PUT` | `/api/media/:id` | Edit `alt`, or replace the file by sending a new `file` |
| `DELETE` | `/api/media/:id` | Delete the row and the file |

All four require authentication. Uploaded files are served publicly from
`/uploads/<filename>`.

```bash
curl -X POST localhost:4000/api/media \
  -H "Authorization: Bearer $TOKEN" \
  -F file=@diagram.png -F alt="Topology diagram"
```

```jsonc
{ "success": true, "data": {
  "id": "clx…", "filename": "9f3c….png", "originalName": "diagram.png",
  "mimeType": "image/png", "size": 48213,
  "url": "http://localhost:4000/uploads/9f3c….png",
  "alt": "Topology diagram", "createdAt": "2026-08-30T07:22:01.881Z" } }
```

Images, video, PDF, Office documents, text/CSV and zip are accepted; anything
else is rejected with `UNSUPPORTED_MEDIA_TYPE`. Files are capped at
`MAX_UPLOAD_MB`. Stored names are random UUIDs plus the original extension, so
no client string ever becomes a filesystem path. Binaries never go into
Postgres — only the metadata row does.

Storage lives behind `src/lib/storage.ts`: moving to S3 or GCS means
reimplementing `upload`, `publicUrl` and `removeFile` there, and nothing above
that file changes.

---

## Release notes

| Method | Endpoint | Auth |
|---|---|---|
| `GET` | `/api/release-notes` | – (published only) |
| `GET` | `/api/release-notes/:slug` | – (published only) |
| `POST` | `/api/release-notes` | ✔ |
| `PUT` | `/api/release-notes/:id` | ✔ |
| `POST` | `/api/release-notes/:id/publish` | ✔ |
| `POST` | `/api/release-notes/:id/unpublish` | ✔ |
| `DELETE` | `/api/release-notes/:id` | ✔ |

```http
POST /api/release-notes
{ "version": "2.4.0", "title": "February 2026", "releasedAt": "2026-02-14",
  "content": "## Added\n\n- Documentation CMS.", "status": "DRAFT" }
```

Content is markdown, rendered through the same sanitiser. Slugs are derived
from version + title and de-duplicated. Listed newest-first by `releasedAt`.

---

## Importing the real documentation

```bash
npm run import-docs
```

Reads `DOCS_SOURCE_DIR` (the portal's `linkeye-docs/docs`) and imports the
authored guide: 45 nodes across five top-level sections. It preserves
hierarchy, titles, filename-prefix ordering, content and internal links —
relative `.md` links are rewritten to portal routes (`[x](../a/b.md#c)` →
`[x](/docs/a/b#c)`) so the stored markdown stays correct through any later
re-render. Unresolvable links are reported, not silently dropped.

Top-level display labels and ordering come from the portal's `nav.config.ts`
(`DOCS_NAV_CONFIG`) when it is readable, matching what the portal shows today;
otherwise titles fall back to each folder's `README.md` heading.

The importer is **idempotent**: nodes are matched on their route, so re-running
updates in place rather than duplicating, and it never deletes — pages the
client added through the CMS survive a re-import. It also seeds the admin user
from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

---

## CMS workflow

The endpoints line up with the admin dashboard flow directly:

| Step | Call |
|---|---|
| Log in | `POST /api/auth/login` |
| Documentation manager | `GET /api/docs/tree` |
| Create folder | `POST /api/docs` `{ type: "FOLDER" }` |
| Create subcategory | `POST /api/docs` `{ type: "FOLDER", parentId }` |
| Create page | `POST /api/docs` `{ type: "PAGE", parentId }` |
| Write content / save draft | `PUT /api/docs/:id` `{ content }` |
| Upload media | `POST /api/media`, then reference `data.url` in the markdown |
| Preview | `GET /api/docs/:path` **with** the token — drafts included |
| Publish | `POST /api/docs/:id/publish` |
| Public portal | `GET /api/docs/index`, `GET /api/docs/:path` — no token |

---

## Security

- `helmet` security headers; CORS restricted to `FRONTEND_URL`, credentials enabled.
- Rate limiting: 300 req/min per IP globally, 10 login attempts per 15 min.
- Zod validation on every request body and query string; unknown fields dropped.
- bcrypt password hashing (cost 12); hashes are never selected into a response.
- Uploads: MIME allow-list, size cap, random server-side filenames, and path
  containment on delete.
- Rendered HTML is sanitised with a tag/attribute allow-list; only `http`,
  `https` and `mailto` URLs survive.
- Secrets come from the environment only. `.env`, `dist/`, `uploads/` and
  `node_modules/` are git-ignored.
- Errors are mapped to stable codes; internals are logged server-side and never
  returned in production.

---

## Project structure

```
prisma/schema.prisma        Data model and migrations
scripts/import-docs.ts      Markdown → database importer
scripts/create-admin.ts     Create or reset the admin account
src/config/env.ts           Validated environment
src/lib/                    prisma, auth (jwt/bcrypt), markdown, storage, errors
src/middleware/             auth, validation, centralised error handling
src/routes/                 auth, docs, media, search, release-notes
src/services/docs.ts        Tree operations (paths, ordering, publishing, search)
src/app.ts, src/server.ts   Wiring and startup
test/api.test.ts            End-to-end suite
```

---

## Tests

`npm run test:unit` — product-space isolation, Matrix scaffolding and draft
visibility on fixture rows. Needs no database and no `.env`.

```bash
npm test
```

Runs the API against a live server and a real database: startup and DB
connectivity, the imported documentation, unauthenticated writes rejected,
login (good and bad credentials), nested folder/page creation, editing,
revisions, publish/unpublish, move, reorder, cycle rejection, subtree path
rewriting on rename, search, media upload/reuse/replace/delete plus MIME
rejection, release-note lifecycle, and error envelopes. The suite cleans up
what it creates, so it is safe to re-run.

## Notes

- `npm audit` reports a high-severity advisory in `deepmerge-ts`, reached only
  through the Prisma **CLI** (`prisma`, a devDependency). It is not in the
  runtime dependency graph; it clears when Prisma ships an updated CLI.
