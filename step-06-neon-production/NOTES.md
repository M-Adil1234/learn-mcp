https://learn-mcp-step-06.adil-mcp.workers.dev/mcp

# Step 06 — Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security

## What this step builds

Step 05's sales server, made production-ready: pooled Neon connections through
Cloudflare Hyperdrive, a separate Neon branch per environment, a least-privilege
connector role, paged list and summary tools, a validated transactional write
tool, and forced row-level security (RLS) on every business table. Step 06 has
its own Worker (`learn-mcp-step-06`) and its own D1 database
(`learn-mcp-step-06-auth`), so Steps 01–05 keep running unchanged.

| Part | Where it lives now |
|---|---|
| Users, sessions, companies, roles, OAuth | D1 `AUTH_DB` (`learn-mcp-step-06-auth`) |
| Business data (sales) | Neon Postgres, reached by the Worker **only** through Hyperdrive binding `HYPERDRIVE` |
| Worker | `learn-mcp-step-06`, own secret `BETTER_AUTH_SECRET`, no `NEON_DATABASE_URL` secret |
| Tools | `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`, admin-only `list_company_members` |

## Hyperdrive and pooled connections

Workers are short-lived and may open many connections at once. A direct Neon
connection per request can exhaust Postgres's connection limit under load.
Hyperdrive keeps a pool of connections to Neon near the database and hands the
Worker a fast pooled connection string through the `HYPERDRIVE` binding, so many
short tool calls reuse a small number of real Postgres connections.

- Config `learn-mcp-step-06-db` (`f4411a927a03495689a2728c4e025bef`) sits in
  front of the production branch (`step-06`, compute host
  `ep-little-firefly-bi8tv57c.c-5.ap-southeast-1.aws.neon.tech`) and connects as
  `mcp_connector`.
- **Query caching is disabled** (`"caching": { "disabled": true }`). Hyperdrive's
  query cache keys on SQL text, not on the transaction-local company setting, so
  two companies running the same SQL text could receive each other's cached rows.
  With caching off, every query goes to Postgres under the current transaction's
  RLS setting.
- `src/db.ts` `forTenant(ctx, fn)` takes the connection string from
  `env.HYPERDRIVE.connectionString`. The deployed Worker has no direct Neon
  connection string, so every tool result proves the request went through
  Hyperdrive.
- Locally, `npm run dev` uses Wrangler's local Hyperdrive connection string
  (`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`) pointing at the
  `dev` branch as `mcp_connector`; it stays in git-ignored `.dev.vars`.

### Configuration note

This repository's steps are configured with Wrangler (`wrangler.jsonc`), and
Wrangler was the logged-in Cloudflare CLI on this machine (`cf` was not logged
in). Step 06 therefore keeps `wrangler.jsonc` with `d1_databases` and
`hyperdrive` bindings, and created the Hyperdrive config with
`wrangler hyperdrive create ... --caching-disabled` (no password printed). The
resulting config has caching disabled and the least-privilege role as origin
user, as required.

## Branches, roles and migrations

- Neon project `learn-mcp-step-05` (`little-tree-81113553`,
  `aws-ap-southeast-1`).
- Branches: `main` (untouched default), `step-05` (Step 05 production),
  `step-05-dev` (renamed old dev branch), **`step-06`** (Step 06 production,
  created from `step-05`), and **`dev`** (created from `step-06` for local work).
- Roles:
  - `neondb_owner` runs migrations, seeding and throwaway test-database setup.
    Its connection strings live only in `.dev.vars` / environment variables.
  - `mcp_connector` is created in SQL migration `006_connector_role.sql` with
    `NOBYPASSRLS NOCREATEDB NOCREATEROLE`, not in the Neon console/API (roles
    created there join `neon_superuser` and get `BYPASSRLS`, skipping RLS).
    Its password is set outside migrations and never committed.
- Privileges (`006_connector_role.sql`):
  - `SELECT, INSERT, UPDATE, DELETE` on `public.customers`, `categories`,
    `products`, `orders`, `order_items`.
  - `SELECT` only on `staging.flat_sales` and `staging.sales_1nf` (staging is
    read-only for the comparison tool).
  - No `CREATE` on schemas `public`/`staging`; no access to
    `public.schema_migrations`.
  - `TRUNCATE` revoked on all business tables from `PUBLIC`, `mcp_connector`
    **and** the owner role (`current_user`), because RLS does not apply to
    `TRUNCATE`.
- Migrations `001`–`005` carry over from Step 05. New files:
  - `006_connector_role.sql` — least-privilege role and grants/revokes.
  - `007_row_level_security.sql` — `ENABLE` + `FORCE ROW LEVEL SECURITY` and
    one `tenant_isolation` policy per business table.
  - `008_paging_indexes.sql` — indexes for cursor paging, summary and filters.
- `npm run migrate` applies to the `dev` branch; `npm run migrate:prod` applies
  to the `step-06` production branch. Re-running is idempotent (advisory lock,
  `schema_migrations` table, transaction per file).
- `npm run seed -- <orgId>` (dev) and `npm run seed:prod -- <orgId>`
  (production) copy the demo company into the learner's company in one
  transaction. The copy function sets `app.tenant_id` for the demo company to
  read and for the target company to delete/insert, so it works under forced RLS.
  Inserts are batched to keep seeding to a few round trips.

## Row-level security

Migration `007_row_level_security.sql` applies to all seven business tables,
including staging:

`public.customers`, `public.categories`, `public.products`, `public.orders`,
`public.order_items`, `staging.flat_sales`, `staging.sales_1nf`.

Each table has:

```sql
ALTER TABLE ... ENABLE ROW LEVEL SECURITY;
ALTER TABLE ... FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ... FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

- `TO PUBLIC` covers every role, not only `mcp_connector`.
- `FORCE` makes policies apply to the table owner too unless the role has
  `BYPASSRLS`; seed and migration scripts set the company explicitly anyway.
- `USING` hides other companies' rows from reads, updates and deletes.
- `WITH CHECK` refuses inserting or moving a row for another company.
- A missing setting returns null (`current_setting(..., true)`), so reads see no
  rows and writes are refused: **fail closed**.

### One company per transaction

Every tool goes through `forTenant(ctx, fn)` in `src/db.ts`. It opens a
transaction, runs
`SELECT set_config('app.tenant_id', $1, true)` with the company id taken only
from the verified access token (never tool input), runs the tool's queries, and
commits (or rolls back on error). The final `true` makes the setting
transaction-local, so a pooled connection never carries one company's setting
into the next request.

### Closing the gaps RLS does not cover (lesson 19.10)

- **Not-found errors:** `create_order` returns the same
  "Customer not found for this company." whether the customer is missing or
  belongs to another company, and the same
  "One or more products were not found for this company." for missing/foreign
  products.
- **`SECURITY DEFINER` / views / materialized views:** no `SECURITY DEFINER`
  functions exist in `public`/`staging`; there are no views or materialized
  views. A catalog test fails if any reachable `SECURITY DEFINER` function or
  any view without `security_invoker=true` is added.
- **`TRUNCATE`:** revoked from both `mcp_connector` and the owner role on every
  business table.
- **Caching:** Hyperdrive query caching disabled.
- **Logs and errors:** tools log only a scope plus error name/code via
  `logDatabaseError`; validation errors return fixed messages; rows, query
  values and connection strings are never logged or returned in unexpected
  errors. Tool errors from the database are replaced with a generic safe message.

## Tools

All tools are built fresh per request; identity comes from the verified token.
No tool accepts SQL or a company id.

- **`describe_schema`** (read-only) — five normalized tables, columns, keys,
  foreign keys and design notes.
- **`answer_business_question`** (read-only) — enum of ten fixed, parameterized
  questions, every query filtered by `org_id = $1`.
- **`compare_designs`** (read-only) — runs the same named question against
  `staging.flat_sales` and the normalized tables and reports differences and
  anomalies.
- **`list_orders`** (read-only) — newest first, with optional `from`, `to`,
  `customer`, `product` filters and opaque cursor pagination
  (`limit` 1–50, default 10). Returns a short page of orders with `customer_id`,
  line items (`product_id`, name, quantity, unit price, line total), plus
  `page.hasMore`, `page.nextCursor` and a small summary of all matching orders.
  The cursor encodes `(ordered_at, order_id)` and is validated; bad cursors and
  date ranges return clear recoverable errors.
- **`get_sales_summary`** (read-only) — totals by `month`, `product` or
  `customer`, optional date range and limit (default 24 months / 10 rows).
  Reuses the reviewed queries behind `answer_business_question` when no date
  range is needed and the limit fits; otherwise runs fixed filtered queries.
- **`create_order`** (write) — validates `customer_id`, non-empty `items`
  (each product once, whole-number quantity 1–1000, at most 50 lines) and
  optional `ordered_at` (`YYYY-MM-DD`, defaults to today UTC). Inside one
  transaction it checks the customer and products belong to the caller's
  company, inserts the order and all `order_items`, copying the current product
  price into `unit_price` (so later catalog changes never rewrite the order),
  reads back the stored total, and commits. Annotations:
  `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`.
- **`list_company_members`** (admin only) — lists company members from D1;
  role read fresh from the membership table on every request.

## Data matrix, planted bugs and the query check

Tests live in `test-db/security.test.ts`:

1. **Role test** reads `rolbypassrls` for `mcp_connector` and fails if true; also
   checks it is not a superuser and cannot create databases/roles.
2. **Privilege test** checks business table rights, staging read-only, no schema
   `CREATE`, no `schema_migrations` access, and no `TRUNCATE` for either role.
3. **Catalog test** checks no reachable `SECURITY DEFINER` function and no view
   without `security_invoker`.
4. **RLS catalog test** checks `relrowsecurity` and `relforcerowsecurity` are
   true on every business table and one `FOR ALL` policy `TO PUBLIC` with
   `USING`/`WITH CHECK` mentioning `app.tenant_id`.
5. **Data matrix (lesson 19.12)** acts as company A against every business table
   and checks: zero B rows visible in any table; A cannot update/delete B rows;
   A cannot insert or move rows into B in any `public` table; a connection with
   no company sees zero rows and its insert is refused; a transaction-local
   setting is gone after commit, so the next query fails closed.
6. **Planted bugs** (temporarily added in tests, then removed):
   - **Bug 1 — `WITH CHECK (true)` insert policy on `public.categories`:**
     caught by the **data matrix**. The matrix's cross-company insert normally
     raises a row-level security error; with the planted permissive policy the
     insert succeeds, so the matrix fails. After removing the policy, the matrix
     blocks the insert again.
   - **Bug 2 — a query outside `forTenant`:** caught by the **data matrix's
     fail-closed check**. With no `set_config`, the same query sees zero rows
     and the insert is refused, proving the matrix would fail if code skipped
     `forTenant`.
   - **Bug 3 — a tool query missing `org_id` in `WHERE`:** **not** caught by the
     data matrix, because RLS still filters rows to the current company (the
     unfiltered query returns only company A's rows and never B's `B-ONLY-9001`
     row). It is caught by the **query check** in `src/query-check.ts`:
     `TENANT_QUERIES` and `ORDER_QUERIES` export every business SQL string, and
     the test fails if any `SELECT`/`UPDATE`/`DELETE` lacks `org_id =` in its
     `WHERE` clause or any `INSERT` lacks `org_id` in its column list. A unit
     test also proves the check flags a `SELECT` that lacks `org_id` even when a
     `JOIN` mentions `org_id`.

So: **data matrix catches policy/write bugs and missing `forTenant`; the query
check catches missing company filters in tool SQL that RLS would mask.**

## Verification

- `npm test`: **59 tests pass** — 32 Worker/MCP tests (3 files: OAuth/auth,
  OAuth network, sales/orders tools) and 27 database tests (schema + security),
  all against a real throwaway Neon Postgres database created and dropped each
  run.
- `npm run typecheck`: passes.
- Migrations: `001`–`008` applied to `dev` and `step-06`; re-running reports
  `0 applied, 8 already applied`.
- Hyperdrive `get` shows name `learn-mcp-step-06-db`, origin host
  `ep-little-firefly-bi8tv57c.c-5.ap-southeast-1.aws.neon.tech` (production
  `step-06` branch), origin user `mcp_connector`, and
  `"caching": { "disabled": true }`.
- Live Worker probes:
  - `GET /mcp` with `Accept: text/html` → `200` status page listing
    `list_orders`, `get_sales_summary`, `create_order`, Hyperdrive and forced
    row-level security.
  - `POST /mcp` without a token → `401` JSON-RPC error with
    `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
  - Protected-resource metadata → `200` with `resource` equal to the Step 06
    `/mcp` URL.
  - `GET /sign-in` → `200`; `GET /mcp/` → `308` redirect to `/mcp`.
- Live end-to-end smoke test through the deployed Worker and real Cloudflare
  Hyperdrive (temporary account, then deleted):
  - Signed up, completed OAuth 2.1 with PKCE and consent, got an access token
    with the personal `orgId`.
  - Seeded that company on the production branch with
    `npm run seed:prod -- <orgId>` (6 customers, 3 categories, 8 products,
    23 orders, 28 order items, 31 flat rows, 28 1NF rows).
  - `tools/list` returned all 7 tools.
  - `list_orders` page 1 (`limit: 3`) returned 3 orders with `hasMore: true`,
    matching orders 23; page 2 returned 3 different orders (0 overlap).
  - `get_sales_summary` by month returned 12 rows.
  - `create_order` created an order (1 item, total `25.00`); the January
    filtered `list_orders` then showed matching orders 1 and revenue `25.00`.
  - Cleanup removed the temporary company's rows from the production branch
    (demo company still has 23 orders) and the temporary account from D1
    (0 users, 0 organizations, 0 OAuth clients remain).
- Post-submission audit (after the learner's sign-in and screenshots):
  - `npm test` re-run: **59 tests pass** (32 Worker/MCP + 27 database);
    `tsc --noEmit` passes; live `/mcp` probes still return `200` status page,
    `401` challenge with metadata, `200` metadata, `200` sign-in page and `308`
    for `/mcp/`.
  - Hyperdrive `get` still shows `learn-mcp-step-06-db`, origin host
    `ep-little-firefly-bi8tv57c.c-5.ap-southeast-1.aws.neon.tech`, origin user
    `mcp_connector`, caching disabled.
  - Production `step-06` catalog re-checked: all 7 business tables have RLS
    enabled and forced with the `tenant_isolation` `FOR ALL TO PUBLIC` policy;
    `mcp_connector` has no `BYPASSRLS`; staging is read-only; neither role has
    `TRUNCATE`; no reachable `SECURITY DEFINER` functions or views.
  - Removed one orphaned smoke-test company from the production branch that
    had no D1 account. Production now holds only `demo-company` and the
    learner's company (`KJ1IOU0mwRdovNqrqNcIad4d0anuwjyI`: 6 customers, 3
    categories, 8 products, 25 orders including the two created in Claude and
    ChatGPT, 30 order items, 31 flat rows, 28 1NF rows).

## Commands

```powershell
# From step-06-neon-production
npm install
npm run migrate        # dev branch owner connection string
npm run migrate:prod   # production branch owner connection string
npm run seed -- <your-company-org-id>        # dev branch
npm run seed:prod -- <your-company-org-id>   # production branch
npm test
npm run dev
npm run deploy
```

Deployed Worker secret (never commit values):

```powershell
npx wrangler secret put BETTER_AUTH_SECRET
```

## Clients and screenshots

Step 06 is not a defence step, so no video is required. The checklist needs
`claude.png` and `chatgpt.png` in this folder, each showing paging through
orders and creating an order in Claude and ChatGPT, with the private sidebar
cropped out. See `client-test-guide.md` for setup, prompts, and how to confirm
requests went through Hyperdrive.

Before the screenshots, the learner signs in once in each client to create the
Step 06 company, then the company is seeded on the production branch with
`npm run seed:prod -- <step-06-company-org-id>`.

## Submission tasks

- [x] Step 05 code copied into `step-06-neon-production/`, renamed
      `learn-mcp-step-06`, with own D1 `learn-mcp-step-06-auth`.
- [x] Neon branches `step-06` (production, from `step-05`) and `dev` (from
      `step-06`); old dev branch renamed `step-05-dev`.
- [x] Hyperdrive config `learn-mcp-step-06-db` in front of production branch,
      caching disabled, bound as `HYPERDRIVE` in `wrangler.jsonc`.
- [x] `mcp_connector` created in SQL migration with `NOBYPASSRLS`, least
      privilege; owner used for migrations/seed/tests.
- [x] `list_orders` (filters + cursor pagination), `get_sales_summary`,
      `create_order` (validated, transactional, copies sale price).
- [x] Forced RLS on every business table with `TO PUBLIC` policy, `USING` and
      `WITH CHECK`, transaction-local `set_config` via `forTenant`.
- [x] Gaps closed: identical not-found errors, no reachable `SECURITY DEFINER`
      functions or non-invoker views, no `TRUNCATE`, caching off, safe logs.
- [x] Data matrix and planted-bug tests pass; query check catches missing
      `org_id` filter.
- [x] Deployed to Cloudflare; live `/mcp` URL verified (status page, 401
      challenge, metadata, sign-in page, trailing-slash redirect, end-to-end
      OAuth + Hyperdrive smoke test).
- [x] `NOTES.md` reflection written and screenshots `claude.png` and
      `chatgpt.png` committed.
- [x] Tagged `step-06-done` and pushed.
- [x] Google Form updated with fork URL, last step `06`, live URL (submitted
      and confirmed by the learner).
- [x] Re-audited after submission against the README checklist: all items
      pass; tags `step-06-done` and `step-06-done-v2` pushed (v2 records the
      form submission in these notes).

## Reflection

I learned how to use Hyperdrive, protect company data with RLS, and create tools that work with the database.
The hardest part was understanding security and fixing errors, but I managed it by testing things and learning step by step.
Next, I want to learn more about database security, SQL, and building real-world applications by myself.
