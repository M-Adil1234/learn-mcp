https://learn-mcp-step-07.adil-mcp.workers.dev/mcp

# Step 07 — Multi-Tenant MCP Servers and Databases

## What this step builds

Step 06's sales server made multi-tenant by design: one tenant context resolved
once per request from the verified token, a tenant router that sends shared-tier
companies to the shared Neon database (row-level security) and enterprise-tier
companies to a dedicated Neon database through their own Hyperdrive binding,
company settings cached in Workers KV under company-scoped keys, company member
tools with an invitation acceptance page, tenant-scoped helpers for later steps,
and a cross-tenant test suite. Step 07 has its own Worker and resources, so
Steps 01–06 keep running unchanged.

| Part | Where it lives |
|---|---|
| Worker | `learn-mcp-step-07` (secret `BETTER_AUTH_SECRET` set with `wrangler secret put`; no Neon connection strings in the deployed Worker) |
| Users, sessions, companies, roles, invitations, OAuth | D1 `AUTH_DB` = `learn-mcp-step-07-auth` (`250a8700-1be4-4c05-9abe-14b9053147df`) |
| Tenant registry | D1 table `tenants` (`org_id`, `tier`, `database_binding`), migration `migrations/0002_tenants.sql` |
| Shared-tier business data | Neon branch `step-07` (`br-bold-mountain-bii0jaup`) via Hyperdrive `learn-mcp-step-07-db` (`48969417a94c47ca924dfaa5d01b1ce7`, binding `HYPERDRIVE`, caching disabled) |
| Enterprise-tier business data | Neon branch `step-07-enterprise` (`br-calm-field-bi0aosy7`) via Hyperdrive `learn-mcp-step-07-enterprise-db` (`3f9dc5db0dfc40ddac5d1d5303ab0455`, binding `HYPERDRIVE_ENTERPRISE`, caching disabled) |
| Settings cache | Workers KV `CACHE` = `learn-mcp-step-07-cache` (`b79cd75a4d68401aa8048c737fd69155`), keys `org:<orgId>:settings` |
| Docs | `TENANCY.md` (decision record, data-touch map, SSO notes, invite limit, test results), this file, `client-test-guide.md` |

## Resources and migrations

- D1 `learn-mcp-step-07-auth` created and migrated (`0001_better_auth_schema.sql`,
  `0002_tenants.sql`).
- KV namespace `learn-mcp-step-07-cache`.
- Neon branches `step-07` (shared) and `step-07-enterprise` (dedicated), both
  parented from `step-06`, with migrations `001`–`009` applied (including
  `009_company_settings.sql`) and the least-privilege `mcp_connector` role
  (`NOBYPASSRLS`).
- Hyperdrive configs created with caching disabled and bound in `wrangler.jsonc`
  (the repo's Wrangler approach, instead of the prompt's `cloudflare.config.ts`/`cf`;
  documented in `TENANCY.md`).
- `npm run migrate` / `npm run migrate:prod` apply the same numbered migrations to
  **both** tenant databases (aliases `migrate:tenants`, `migrate:tenants:prod`).
  Production run applied `009_company_settings.sql` to both branches.
- `npm run seed:prod -- <orgId> [--enterprise]` copies the demo company into a
  company in the shared (or dedicated) database.

## Tenant context and router

- `src/tenant.ts`: `TenantContext` = `{ orgId, userId, role, tier, databaseBinding }`
  (tier is in the context but only the router reads the binding);
  `resolveTenant(env.AUTH_DB, claims)` runs once per request from the verified
  access token's `sub` and `orgId`, joins `member` + `tenants`, and returns `403`
  when the token names no company, the user is no longer a member, or the tenant
  row is invalid. The role is read from D1 on every request (never from the token).
- `src/index.ts`: `requireMcpAuth` wrapper resolves the tenant and stores it in an
  `AsyncLocalStorage` request store; every tool, resource and prompt handler gets
  it from `requireTenant()`.
- `src/auth.ts`: the `orgId` access-token claim is the session's active
  organization, and only if a `member` row exists.
- `src/tenant-router.ts`: `forTenant(ctx, fn)` is the only code that maps
  `databaseBinding` to a Hyperdrive binding; `src/db.ts` `runTenantTransaction`
  sets `app.tenant_id` for one transaction with `set_config(..., true)` under
  forced RLS. Tool code never checks the tier.
- Helpers: `tenantKey(ctx, ...parts)` (e.g. `org:<orgId>:settings`, parts
  URI-encoded), `tenantObjectName(ctx)` (`org:<orgId>`), `tenantEnvelope(ctx,
  requestId)` returning `TenantEnvelope` `{ orgId, userId, requestId }`;
  unit tests in `test/tenant.test.ts`.

## Tools

Twelve tools, all strict (`additionalProperties: false`) with no SQL, company or
user id inputs; annotations:

| Tool | Annotations (readOnly / destructive / idempotent) | Notes |
|---|---|---|
| `describe_schema` | true / false / true | schema only, through `forTenant` |
| `answer_business_question` | true / false / true | ten fixed parameterized questions |
| `compare_designs` | true / false / true | flat vs normalized, anomalies |
| `list_orders` | true / false / true | filters + cursor paging, scoped by RLS |
| `get_sales_summary` | true / false / true | month / product / customer totals |
| `create_order` | false / false / false | validated transactional write |
| `list_my_companies` | true / false / true | caller's companies + reconnect note; no switch tool |
| `get_company_settings` | true / false / true | Neon via RLS, cached in KV under `tenantKey(ctx, "settings")` |
| `update_company_settings` | false / false / true | admin only, writes Neon, clears cache |
| `list_company_members` | true / false / true | admin only, returns `memberId`, `userId`, `email`, `role` |
| `invite_member` | false / false / false | admin only, adapter call, returns accept link, no email sent |
| `remove_member` | false / true / false | admin only, by membership id, refuses self-removal |

Non-admins calling an admin tool get a tool error `403 Forbidden: only company
admins …` with no structured result. Any argument named `org_id`, `orgId`,
`organizationId`, `user_id`, `userId` or `company` is rejected by the strict
schema before a handler runs.

## Resources and prompts

- Resource `sales://company/settings` — the caller's settings via
  `getCompanySettings(env, tenant)` (tenant-scoped KV + `forTenant`).
- Resource template `sales://orders/{orderId}` — one order via `forTenant` and
  `tenant.orgId`; another company's order returns "Order not found for this
  company."
- Prompt `company_overview` — company name from D1 by `tenant.orgId`, settings
  and sales through the tenant context; empty strict args.
- Prompt `order_review` — takes only `orderId`, looks it up through `forTenant`;
  a foreign id is refused; strict args reject extra fields.

## Company settings, invitations, switching and removal

- Settings are stored in `public.company_settings` (migration `009`) with forced
  RLS, connector privileges `SELECT`/`INSERT`/`UPDATE` only, defaults `USD`, month
  1, threshold 0 when a company has no row. Cached JSON carries `orgId` and is
  verified on read; update clears the cached key.
- `/companies` (signed-in browser page) lists the user's companies and posts to
  `/companies/switch`; the server checks membership, calls Better Auth's
  `setActiveOrganization`, and tells the user to reconnect their AI app. No
  `switch_company` tool exists: old tokens stay on their original company.
- `invite_member` uses Better Auth's organization adapter directly (plugin HTTP
  endpoints expect a browser session) after checking the admin role. No email is
  sent; it returns `<BASE_URL>/accept-invitation?id=<id>`.
- `/accept-invitation` GET/POST accepts only a signed-in user with a verified
  email that matches the invitation's email; missing/unknown/expired/used
  invitations, wrong email, unverified email and cross-site POSTs are refused
  with clear errors. Demo accounts are unverified because no email is sent, so an
  operator marks the test account verified in D1
  (`UPDATE user SET emailVerified = 1 WHERE email = '…'`).
- `remove_member` deletes the membership through the adapter; the removed
  member's existing token fails on the next request because membership is
  re-checked every request.

## Per-company SSO

Optional and not enabled in this deployment (needs a real/test company identity
provider account and credentials). `TENANCY.md` explains the design with Better
Auth's SSO plugin, how it differs from the Step 04 OAuth/SSO setup, and what
happens when a person belongs to two companies.

## Tests

`npm test` (exit 0):

- Worker suite: **5 files, 55 tests passed** — `test/auth.test.ts` 16,
  `test/oauth-network.test.ts` 7, `test/sales.test.ts` 10, `test/tenant.test.ts`
  5 (helpers: `tenantKey`, `tenantObjectName`, `TenantEnvelope`, `isAdmin`),
  `test/tenancy/tenancy.test.ts` 17 (cross-tenant suite with company A on the
  shared database and company B on the dedicated enterprise database).
- Database suite: **2 files, 29 tests passed** — `test-db/schema.test.ts` 14,
  `test-db/security.test.ts` 15.
- The test runner created throwaway shared + enterprise Neon databases,
  migrated both with all 9 migrations, and dropped both afterwards.

Cross-tenant coverage: tools (A trying B's data, guessed ids, extra
`org_id`/`orgId`/`user_id`/`userId`/`company` arguments rejected by strict
schemas), resources (`sales://orders/{orderId}`, `sales://company/settings`),
prompt `order_review` and `company_overview`, KV keys and a poisoned cache
entry, a direct query with `WHERE` removed (RLS still blocks), switching to a
non-member company (403), removed member's next call (403 on every MCP
method), demoted admin losing admin tools, invitation acceptance (wrong email,
unverified email, cross-site POST, reuse), and a two-company user switching by
reconnect. Full narrative and results are in `TENANCY.md`.

## Verification

- `npx tsc --noEmit` passes.
- Remote D1 `learn-mcp-step-07-auth` migrated: `0001_better_auth_schema.sql`,
  `0002_tenants.sql` (table `tenants` + trigger `organization_tenants_after_insert`).
- Production Neon migrations applied to both branches: 9 applied, 0 pending
  (including `009_company_settings.sql`).
- Worker deployed: `https://learn-mcp-step-07.adil-mcp.workers.dev`, version
  `00a74027-0376-450e-a342-19475e2f73f8`, secret `BETTER_AUTH_SECRET` set
  (Worker secret list shows it; value never committed).
- Live-test bug fixed and redeployed: HTML pages used
  `Referrer-Policy: no-referrer`, so Chrome submitted the invitation form with
  `Origin: null` and the same-origin guard refused it as "from another site".
  Pages now send `Referrer-Policy: same-origin` (header and meta) and the guard
  accepts `Origin: null` only with browser-controlled `Sec-Fetch-Site:
  same-origin`; cross-site posts are still refused. `test/auth.test.ts` and
  `test/tenancy/tenancy.test.ts` cover the header and both cases.
- Live checks:
  - `GET /mcp` (HTML) → `200`, status page lists the tenant tools alongside
    `list_my_companies`, `get_company_settings`, `invite_member`, Hyperdrive
    and row-level security.
  - `POST /mcp` without a token → `401` with
    `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-07.adil-mcp.workers.dev/.well-known/oauth-protected-resource/mcp"`.
  - `GET /.well-known/oauth-protected-resource/mcp` → `200`, `resource` =
    `https://learn-mcp-step-07.adil-mcp.workers.dev/mcp`, authorization server
    `https://learn-mcp-step-07.adil-mcp.workers.dev/api/auth`.
  - `GET /api/auth/.well-known/oauth-authorization-server` → `200`,
    `GET /api/auth/jwks` → `200` (same URL pattern as Step 06).
  - `GET /sign-in` → `200` ("Sign in or create your account").
  - `GET /mcp/` → `308` redirect to `/mcp`.
  - `GET /companies` signed out → `200` (sign-in prompt page).

## Client testing and screenshots

`client-test-guide.md` has the deployed steps and prompts: two users in
different companies listing orders, member refused / admin allowed for settings,
reconnecting to switch companies, cross-company order id refused, and optional
enterprise promotion with how to confirm which database each company's queries
reached.

- [x] Tested in Claude and ChatGPT with two users in different companies and a
      cross-company refusal; screenshots committed as `claude.png` and
      `chatgpt.png` (private areas cropped).
- [x] Tagged `step-07-done` and pushed.
- [x] Google Form updated with the fork URL
      `https://github.com/M-Adil1234/learn-mcp`, last step `07`, and the Step 07
      live URL `https://learn-mcp-step-07.adil-mcp.workers.dev/mcp` (submitted
      and confirmed by the learner).

## Commands

```powershell
# From step-07-multi-tenancy
npm install
npm run migrate        # both development databases (shared + enterprise)
npm run migrate:prod   # both production databases
npm run seed:prod -- <orgId> [--enterprise]
npm test
npm run typecheck
npm run deploy
npx wrangler secret put BETTER_AUTH_SECRET
```

## Reflection

I learned how one server can serve many companies safely by taking the company from the verified token, routing each company to the right database, and proving the separation with cross-tenant tests.
The hardest part was wiring the tenant context through every tool, KV key, resource, prompt and invitation page, and I got past it by testing each layer and fixing the failures one at a time.
Next, I want to learn how to use tenant-scoped helpers like `tenantObjectName` and `TenantEnvelope` for Durable Objects, queues and workflows in the later steps.
