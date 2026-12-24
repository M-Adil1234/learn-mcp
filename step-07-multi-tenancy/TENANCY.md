# Step 07 — Tenancy Decision Record

Live MCP endpoint: `https://learn-mcp-step-07.adil-mcp.workers.dev/mcp`

Stockroom signs many small distributors on a shared plan and one large retailer
that insists on its own database and its own sign-in. This document records the
isolation models considered, the model chosen for each kind of customer, every
place this server touches company data and how each gets the tenant context,
the invitation acceptance limit, the optional per-company SSO design, and the
cross-tenant test results.

## 1. Isolation models compared

| Model | Isolation | Cost | Migrations | Noisy neighbours | Backups and restore | Compliance |
|---|---|---|---|---|---|---|
| **Shared schema + row-level security (pool)** — every company's rows in the same tables, a policy compares `org_id` to a transaction-local setting | Logical: enforced by Postgres policies (`USING` + `WITH CHECK`, `FORCE`, `TO PUBLIC`). A policy bug or a role with `BYPASSRLS` exposes every company. | Lowest: one Neon database and one Hyperdrive config serve all companies. | One numbered set applied once to the shared database. Adding an index or column touches everyone at once. | Shared compute and connections; one heavy company can slow the rest. Needs per-company limits; a dedicated tier is the escape hatch. | The whole database is one backup/PITR timeline. Restoring one company means restoring alongside others or copying rows out selectively. | Fine for most products. Some contracts or regulations require a separate database, and this model cannot claim that. |
| **Schema per tenant (bridge)** — one Postgres schema with its own tables per company in one database | Better naming separation, but the same database roles, connections and server. Row-level security is still needed because schemas and roles may not be separate. | Medium: one database, but thousands of tables/schemas grow the catalog. | Every migration runs once per schema (`N` times). One schema can drift if a migration fails halfway. | Still shared compute and connections; noisy neighbours remain a problem. | Can dump/restore one schema partly, though global objects and sequences complicate it. | Better than shared tables for data grouping, weaker than a separate database. |
| **Database per tenant (silo)** — each company gets its own Neon database/branch, own Hyperdrive config | Strongest: companies do not share tables, roles or connections, so even a missing `WHERE` cannot read another company's rows from the same tables. | Highest: one database/branch and one Hyperdrive config per company (or per enterprise customer). | The same numbered migrations must be applied to every tenant database by a script. | Contained: another company's load and connection use are isolated. | Independent backups, PITR and restore per company. | Meets "own database", residency and strict audit requirements without argument. |

Other alternatives considered and rejected for Step 07:

- **Separate Worker/deployment per customer** — simplest isolation, but every
  change ships many times and each customer has its own runtime.
- **A database per tenant for everyone** — stronger than needed for small
  distributors and multiplies cost and migration runs.
- **Putting the company in a tool argument and letting the model choose** —
  never acceptable: tool arguments are untrusted model output.

## 2. Decision

- **Shared schema with forced row-level security for most companies (shared
  tier).** Small distributors share the `step-07` Neon branch through the
  `learn-mcp-step-07-db` Hyperdrive config (binding `HYPERDRIVE`, query caching
  disabled). Migration `007_row_level_security.sql` turns on and forces RLS on
  every business table with one `tenant_isolation` policy (`TO PUBLIC`,
  `USING` and `WITH CHECK` both compare `org_id` to
  `current_setting('app.tenant_id', true)`), so a missing company fails closed.
- **A dedicated Neon database for the enterprise tier.** The large retailer has
  its own Neon branch `step-07-enterprise` and its own Hyperdrive config
  `learn-mcp-step-07-enterprise-db` (binding `HYPERDRIVE_ENTERPRISE`), with the
  same schema, connector role and row-level security. If its data ever leaves
  the shared tables it moves to a database only it uses; its tools are the same
  code.
- **The tenant registry lives in the control plane**, D1 `AUTH_DB`
  (`learn-mcp-step-07-auth`), migration `migrations/0002_tenants.sql`:

  ```sql
  tenants (
    org_id text primary key references organization(id) on delete cascade,
    tier text not null default 'shared' check (tier in ('shared','enterprise')),
    database_binding text not null default 'HYPERDRIVE'
      check (database_binding in ('HYPERDRIVE','HYPERDRIVE_ENTERPRISE')),
    created_at date not null default current_timestamp,
    check ((tier = 'shared' and database_binding = 'HYPERDRIVE')
        or (tier = 'enterprise' and database_binding = 'HYPERDRIVE_ENTERPRISE'))
  )
  ```

  Every existing organization was backfilled as `shared`, and an
  `AFTER INSERT` trigger on `organization` gives every new personal company a
  shared row automatically. The paired check stops a company from being marked
  enterprise while still pointing at the shared binding (or the reverse).
- **Promoting a company is an explicit, audited update** after its dedicated
  database exists, its migrations have been applied and its data is copied:

  ```sql
  UPDATE tenants SET tier = 'enterprise', database_binding = 'HYPERDRIVE_ENTERPRISE'
  WHERE org_id = '<org-id>';
  ```

- **The tenant router is the only code that knows the tier.**
  `src/tenant-router.ts` `forTenant(ctx, fn)` reads `ctx.databaseBinding`
  (resolved from the `tenants` row by `resolveTenant`), gets that binding's
  Hyperdrive connection string, and runs `runTenantTransaction` in
  `src/db.ts`: one Postgres transaction with
  `set_config('app.tenant_id', $1, true)`. Tool code calls
  `forTenant(tenant, (client) => ...)` and never inspects `tier` or
  `databaseBinding`.
- **Migrations are shared across tiers.** Migrations `001`–`009` live in
  `db/migrations/` and are applied to **both** databases by the same scripts:
  - `npm run migrate` / `npm run migrate:tenants` — development databases
    (`NEON_DATABASE_URL`, `NEON_ENTERPRISE_DATABASE_URL`).
  - `npm run migrate:prod` / `npm run migrate:tenants:prod` — production
    databases (`NEON_PRODUCTION_DATABASE_URL`,
    `NEON_PRODUCTION_ENTERPRISE_DATABASE_URL`).
  Each target uses the same `schema_migrations` table and advisory lock, so a
  new migration reaches shared and enterprise databases in one run.

### Configuration note: Wrangler instead of `cf`

This repository configures every step with Wrangler (`wrangler.jsonc`, `npm run
deploy`), and Steps 01–06 are unchanged. Step 07 therefore follows the same
approach instead of the `cloudflare.config.ts`/`cf` prompt: `wrangler.jsonc`
binds both Hyperdrive configs, the D1 database and the KV namespace, and the
two Hyperdrive configs were created with `wrangler hyperdrive create
--caching-disabled` so query caching is off (same reason as Step 06: cached
query text does not carry the transaction-local tenant setting).

## 3. One tenant context per request

`src/tenant.ts` defines `TenantContext`:

```ts
type TenantContext = {
  orgId: string;        // from the verified access token's orgId claim
  userId: string;       // from the verified token's sub
  role: string;         // membership role re-read from D1 on this request
  tier: "shared" | "enterprise";
  databaseBinding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
};
```

- **How the token gets its company.** In `src/auth.ts`,
  `companyClaimForSession` puts the session's `activeOrganizationId` into the
  access token's `orgId` claim **only if** a `member` row exists for that user
  and organization. The role is deliberately not put in the token; it is read
  from D1 on every request. A token speaks for one company for its whole life.
- **How each request resolves its tenant.** After the MCP handler verifies the
  access token, `resolveTenant(env.AUTH_DB, { userId, orgId })` runs one D1
  query joining `member` and `tenants` on `(userId, orgId)`. Missing `orgId` →
  `403` "This access token does not name a company…"; no membership row → `403`
  "You are not a member of this company…"; invalid tier/binding pair → `403`
  "This company is not configured…". The resolved `TenantContext` is stored in
  an `AsyncLocalStorage` request store for that request only. Every tool,
  resource and prompt handler obtains it with `requireTenant()`; there is no
  handler that reads a company id from input.
- **Membership and role are re-checked on every request**, so removing a
  member refuses their very next call even with an unexpired token, and a
  demoted admin loses admin tools on their next call while reads keep working.
- **Strict inputs.** Every tool and prompt uses a strict Zod schema
  (`z.strictObject`) and none has `org_id`, `orgId`, `organizationId`,
  `user_id`, `userId`, `company`, or `companyId` parameters. Passing one is
  rejected by schema validation before any handler runs.
- **Helpers for later steps** (unit-tested in `test/tenant.test.ts`):
  - `tenantKey(ctx, ...parts)` → `org:<encodedOrgId>:<part>:…`, e.g.
    `tenantKey(ctx, "settings")` → `org:<orgId>:settings`. Each part is
    URI-encoded so a colon inside a part cannot forge another company's key;
    empty companies/parts are refused.
  - `tenantObjectName(ctx)` → `org:<encodedOrgId>`, the deterministic name for
    a company's Durable Object.
  - `TenantEnvelope` = `{ orgId, userId, requestId }`, built with
    `tenantEnvelope(ctx, requestId)`. Later queue messages, Workflow params,
    tasks and events carry this envelope. A consumer must re-check current
    membership and role in D1 before doing consequential work, because rights
    can change between enqueue and execution.

## 4. Where the server touches company data, and how each gets tenant context

| Place | Company data touched | How it gets the tenant context |
|---|---|---|
| Access token (`src/auth.ts`) | `orgId` claim, `sub` | Claim issued from the session's active organization only when the user is a member; never from tool arguments. |
| Request resolution (`src/index.ts` → `src/tenant.ts`) | D1 `member`, `tenants` | `resolveTenant` runs once per request from verified claims; `403` before any handler if not a member or misconfigured; stored in request-scoped `AsyncLocalStorage`. |
| **Tools — sales reads/writes** (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`) | Neon business tables (`customers`, `categories`, `products`, `orders`, `order_items`, `staging.*`) | `requireTenant()` → `forTenant(tenant, (client) => …)`; every query also takes `tenant.orgId` as its `$1` parameter. Router picks the shared or dedicated DB; RLS binds rows to the transaction's `app.tenant_id`. |
| **Tools — company admin** (`list_my_companies`, `get_company_settings`, `update_company_settings`, `list_company_members`, `invite_member`, `remove_member`) | D1 organizations/members/invitations, Neon `company_settings`, KV cache | `requireTenant()`; D1 queries bound to `tenant.userId` or `tenant.orgId`; settings through `forTenant` + `tenantKey(tenant, "settings")`; admin tools check `isAdmin(tenant)` against the freshly read role and return `403 Forbidden: …` to non-admins; `invite_member`/`remove_member` call Better Auth's organization adapter with `tenant.orgId`/`tenant.userId`, verifying a targeted member belongs to the caller's company. |
| **Resources** | `sales://company/settings`, `sales://orders/{orderId}` | Handlers call `requireTenant()`: settings via `getCompanySettings(env, tenant)` (KV key + `forTenant`); order via `forTenant(tenant, getOrderById(client, tenant.orgId, orderId))`. Another company's order id returns "Order not found for this company." |
| **Prompts** | `company_overview`, `order_review` | `requireTenant()`; organization name read from D1 by `tenant.orgId`, settings/summary/order read through `forTenant`; `order_review` takes only `orderId`, and a foreign id is refused with `InvalidParams`. Prompt args schemas are strict. |
| **Workers KV (`CACHE`)** | Cached company settings | Key is always `tenantKey(ctx, "settings")` = `org:<orgId>:settings`. The JSON value also carries `orgId`; on read a payload with a different `orgId` is discarded and refreshed from Neon. TTL 300 s. `update_company_settings` clears the key (delete with retries, or overwrite with the saved value if delete fails). |
| **D1 `AUTH_DB`** | Users, sessions, organizations, members, invitations, OAuth clients/tokens, `tenants` | Control plane, not business data. Every scoped lookup includes `tenant.userId`/`tenant.orgId`; the invitation accept page checks the signed-in user's email and verification flag; `/companies` and `/companies/switch` verify membership before changing the session. |
| **Logs / errors / observability** | Error diagnostics only | `logDatabaseError(scope, error)` logs only a fixed scope plus error `name`/`code`; no rows, query values, emails, company ids or connection strings. Validation errors are fixed strings; database errors returned to the model are generic safe messages. |
| **Tenant router / RLS** (`src/tenant-router.ts`, `src/db.ts`) | Neon connection choice, transaction-local `app.tenant_id` | `forTenant` maps `tenant.databaseBinding` to the Hyperdrive binding; `runTenantTransaction` sets `app.tenant_id` with `set_config(..., true)` so pooled connections never carry one company's setting to the next request. |
| **Later background work** (queue messages, Workflows, tasks, events) | `TenantEnvelope` | Built from `tenantEnvelope(ctx, requestId)`. Consumers must re-resolve membership/role from D1 before any consequential write. Helpers are unit-tested; no background consumer exists in this step. |

## 5. Company settings, members and switching

- **`list_my_companies`** lists every company the caller belongs to, with
  role, tier and which company the current token speaks for. It tells the user
  to reconnect the app to work in another company. **There is no
  `switch_company` tool**: the company comes from the verified token.
- **Switching by reconnect.** A signed-in browser page `/companies` lists the
  user's companies and posts to `/companies/switch`; the server checks
  membership and calls Better Auth's `setActiveOrganization` on the session.
  Reconnecting the AI app (a fresh OAuth authorize) then issues a token whose
  `orgId` claim is the newly chosen company. An old token keeps speaking for
  its original company and can never switch. A user who belongs to two
  companies (e.g. a personal company and an invited company) picks each in turn
  this way. A `POST /companies/switch` for a company the user does not belong to
  returns `403` and leaves the session unchanged.
- **Settings.** `get_company_settings` reads `public.company_settings`
  (`org_id`, `currency` three-letter uppercase, `fiscal_year_start_month` 1–12,
  `sales_threshold` ≥ 0) in Neon through RLS and caches it in KV under
  `org:<orgId>:settings`. A company with no row yet gets defaults (`USD`, month
  1, threshold 0). `update_company_settings` is admin-only, merges omitted
  fields with current values, writes with `updated_by = tenant.userId`, and
  clears the cache. Migration `009_company_settings.sql` puts forced RLS on
  the table, gives `mcp_connector` only `SELECT`/`INSERT`/`UPDATE`, and revokes
  `DELETE`/`TRUNCATE`.
- **Admin tool errors.** Non-admins calling `update_company_settings`,
  `list_company_members`, `invite_member` or `remove_member` receive a tool
  error beginning `403 Forbidden: only company admins …` and no structured
  result. The role is read fresh from D1 on every request, so a demoted admin is
  refused on the next call with the same token.

### Invitations and their acceptance limit

- `invite_member` (admin only) creates a pending invitation through Better
  Auth's organization adapter inside the caller's tenant context (the plugin's
  HTTP endpoints expect a signed-in browser session, so the tool checks the
  admin role itself and calls `getOrgAdapter(...)` directly). It refuses an
  existing member, an email that already has a pending invitation and a
  company already at Better Auth's default limit of 100 pending invitations.
- **No email is sent.** The tool returns an acceptance link
  `<BASE_URL>/accept-invitation?id=<invitationId>` and says so. The admin
  shares that link directly.
- **Acceptance is limited to the matching signed-in user with a verified
  email.** `GET /accept-invitation?id=…` requires a signed-in session (a
  signed-out visitor is sent to `/sign-in?next=/accept-invitation…`). The page
  shows the invitation only when it is pending and unexpired, the signed-in
  user's email matches the invited email (case-insensitive) and the user's
  email is marked verified (`emailVerified === true`). Otherwise it returns
  `403` with a clear reason (`400` for a missing id, `404` for an unknown or
  already-used invitation). The actual accept is a same-origin `POST
  /accept-invitation` (cross-site POSTs get `403`) calling
  `auth.api.acceptInvitation`, which creates the membership with the invited
  role and makes that company the session's active company. The accepted
  invitation cannot be reused.
- **Demo accounts are unverified because there is no email provider.** A
  production deployment would add a verification email; for the bootcamp demo
  an operator marks a test account verified in D1
  (`UPDATE user SET emailVerified = 1 WHERE email = '<email>'`, see
  `markEmailVerified` in `test/helpers.ts`). Unverified invitees are refused at
  both GET and POST, and no membership row is created.
- **Removal.** `remove_member` (admin only, `destructiveHint: true`) takes a
  membership id, confirms it belongs to the caller's company, refuses
  self-removal, and deletes it through the adapter. The removed person's
  existing token is refused on their very next call because membership is
  re-checked on every request; reconnecting also fails because the token hook
  refuses to claim a company the user no longer belongs to.

## 6. Optional per-company SSO

Per-company SSO was not enabled in this deployment (it is optional in the
step, and enabling it needs a real/test OIDC or SAML identity provider account
and credentials that only the learner can create). The intended design with
Better Auth's SSO plugin is:

- Register an SSO provider record for the company (OIDC issuer/client
  credentials or SAML metadata) and link it to the organization by
  `organizationId`. Staff enter their company's email domain or provider id at
  sign-in, are sent to the company's identity provider, and Better Auth creates
  or links their user account and maps them into that organization with the
  member role. The company's IdP proves who the person is; this server still
  decides company and role, and every request still resolves the tenant from
  the token and D1 membership.

**How this differs from the Step 04 SSO setup.** Step 04 added the OAuth/MCP
auth server and noted per-company SSO as an optional extension; it was not
enabled then either (same reason: needs an IdP account). Step 04's notes also
distinguish SSO from Enterprise-Managed Authorization (EMA): SSO is a human
signing in with their company account, whereas EMA lets the company's identity
provider authorize the AI app without a consent click. Step 07 adds the
multi-tenant organization layer that makes per-company SSO meaningful: each SSO
provider maps to one company (organization) rather than a single shared app
login, and the resulting membership still feeds the same `resolveTenant` /
`tenants` registry used for all other users. The organization plugin and SSO
plugin share Better Auth's user/session/member tables in D1.

**What happens when someone belongs to two companies.** An SSO sign-in maps the
person into the organization tied to the identity provider they used, so the
active organization for that session is the organization associated with that
sign-in (and the OAuth token's `orgId` claim reflects the session's active
organization only if they are a member). If the person is already a member of
another company (for example their personal company or another employer's
organization), that membership is unchanged. To work in the other company they
switch the browser session's active organization on `/companies` and reconnect
the AI app; an existing token keeps speaking for the company it was issued
for. If SSO would place them in a company they already belong to, the existing
membership and role are reused; this server never merges or widens roles from
another company.

## 7. Cross-tenant test suite and results

`npm test` runs the worker suite, the database suite and
`test/tenancy/tenancy.test.ts` (Worker tests inside
`vitest.config.ts`). The tenancy suite creates two real companies, seeds one
on the **shared** tier and promotes the other to the **enterprise** tier in the
D1 `tenants` registry so it uses the dedicated enterprise database, plus decoy
rows labelled with the other company's id in the shared database. It then acts
as company A and tries to reach company B through every path:

- **Tools:** every tool with extra `org_id`/`orgId`/`user_id`/`userId`/
  `company` arguments (and nested item arguments) → strict-schema validation
  errors before any handler; `list_orders`, `get_sales_summary`,
  `answer_business_question`, `compare_designs`, `describe_schema` contain only
  A's rows; B-only order/customer/product ids passed to `create_order` return
  the same not-found messages as unknown ids; member/admin tools refuse a
  foreign member id and never modify the other company.
- **Resources and prompts:** `sales://company/settings` returns each company's
  own settings; the guessed B-only order URI and the shared order id with the
  modified date return "Order not found for this company."; `order_review`
  with a foreign id fails; `company_overview` contains only the caller's
  company; extra prompt arguments are rejected.
- **KV:** settings are cached under `org:<orgA>:settings` and
  `org:<orgB>:settings`, each payload carries its own `orgId`, and a poisoned
  key carrying B's payload is refused and replaced from A's database.
- **SQL with `WHERE` removed:** direct `runTenantTransaction` queries with no
  `org_id` filter still see only the current company's rows through RLS on the
  shared database; cross-company updates affect 0 rows and inserts raise
  row-level security errors; a connection with no tenant setting fails closed.
- **Tier routing:** A's queries return A's shared-database values while B's
  queries return B's dedicated enterprise-database values (including a B-only
  order and a date that differs from A's copy of the same order id), and B's
  write lands only in the enterprise database.
- **Switch and membership:** `/companies/switch` to a non-member company
  returns `403` and leaves the session alone; a tampered session issues a token
  without an `orgId` claim; a removed member's token is refused on every MCP
  method on the next call; a demoted admin loses all admin tools immediately;
  invitation acceptance refuses wrong email, unverified email, cross-site POST
  and reused invitations, and accepts only the verified matching signed-in
  user; a user in two companies switches by reconnect and keeps each old token
  scoped to its own company.

**Latest run (`npm test`, exit 0):**

- Worker suite (`vitest.config.ts`): **5 files, 55 tests passed** —
  `test/auth.test.ts` 16, `test/oauth-network.test.ts` 7, `test/sales.test.ts`
  10 (incl. the 12-tool catalogue, annotations, strict-arg rejection),
  `test/tenant.test.ts` 5 (helper units), `test/tenancy/tenancy.test.ts` 17.
- Database suite (`vitest.db.config.ts`): **2 files, 29 tests passed** —
  `test-db/schema.test.ts` 14, `test-db/security.test.ts` 15.
- `scripts/test.mjs` created two throwaway Neon databases (one on the shared
  branch, one on the enterprise branch), migrated both with all 9 migrations,
  ran both suites, and dropped both databases afterwards.

Every cross-tenant attempt in the tenancy suite fails as required; the suite
also reaches company B through its own tools, resources and prompts to prove the
enterprise database path works and stays separate. The suite also covers the
live-tested browser form case: acceptance page headers use
`Referrer-Policy: same-origin`, a same-origin form POST with `Origin: null` is
accepted only with `Sec-Fetch-Site: same-origin`, and an opaque cross-site POST
is refused.

## 8. How to confirm which database each company's queries reached

- **In the running server:** the `tenants` row for each company in D1
  (`npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "SELECT
  org_id, tier, database_binding FROM tenants"`) shows `HYPERDRIVE` or
  `HYPERDRIVE_ENTERPRISE`. `npx wrangler hyperdrive list` / `get` shows the two
  configs and their distinct Neon origin hosts (`step-07` shared branch,
  `step-07-enterprise` dedicated branch) with caching disabled.
- **In a database client (owner connection, never committed):** company A's
  settings and orders exist in the shared branch's database, while company B's
  settings, B-only order and created order exist only in the enterprise
  branch's database. The cross-tenant test asserts exactly this at the
  database level for both tiers.
- **In tests:** `tenantConnectionString({ databaseBinding })` units show the
  two bindings map to different hosts, and the tenancy test reads back the
  saved settings from each throwaway database using the owner connection.

## Commands

```powershell
npm install
npm run migrate        # both development databases (shared + enterprise)
npm run migrate:prod   # both production databases
npm run seed -- <orgId>            # development seed (add --enterprise for the dedicated DB)
npm run seed:prod -- <orgId>
npm test
npm run deploy
```
