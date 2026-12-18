https://learn-mcp-step-04.adil-mcp.workers.dev/mcp

# Step 04 - Adding Authorization with Better Auth and D1 (Notes)

## What this server is

`learn-mcp-step-04` is the notes server from steps 2 and 3, now behind OAuth 2.1 sign-in. It is a separate Worker with its own storage so steps 01-03 keep working:

| Resource | Name | Binding |
|---|---|---|
| Worker | `learn-mcp-step-04` | - |
| Notes KV | `learn-mcp-step-04-notes` (`8e44bac4d6b4425fa6c60b29e29c5d11`) | `NOTES` |
| Auth D1 | `learn-mcp-step-04-auth` (`36b4393e-019a-4222-a85d-1fdc07254ac1`) | `AUTH_DB` |
| Live endpoint | `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp` | - |

Notes stay in Workers KV. D1 holds authentication data only: users, sessions, accounts, verification, JWKS, OAuth clients/tokens/consents, companies, members and invitations.

## OAuth sign-in flow

1. A client calls `/mcp` without a token. `requireMcpAuth` returns HTTP `401` with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"` and exposes that header for browsers.
2. The client reads protected-resource metadata (`resource` = this `/mcp` URL, authorization server = `.../api/auth`), then authorization-server and OpenID metadata (`issuer`, authorization/token/JWKS endpoints, PKCE `S256`, CIMD and DCR support).
3. The client identifies itself with a Client ID Metadata Document (CIMD, preferred for MCP `2026-07-28`) or, for older clients, RFC 7591 Dynamic Client Registration (`POST /api/auth/oauth2/register`) as the allowed fallback. Public fallback registrations cannot use `client_credentials`.
4. Better Auth sends the browser to `/sign-in` with a signed OAuth query, then to `/consent`. The user creates an account or signs in with email/password and chooses Allow or Deny.
5. The client exchanges the authorization code with PKCE at `/api/auth/oauth2/token`. The JWT access token carries `sub` (user id), `orgId` (the company chosen for the session) and standard claims such as `iss`, `aud` (this `/mcp` URL), `exp` and `azp`. The role is deliberately not put in the token.
6. Every request to `/mcp` verifies the token signature (Better Auth JWKS), issuer, audience, expiry and `azp`. For a valid token, the Worker reads the current `role` from the `member` table in D1 on every request. A token with no company, or one whose membership row was removed, gets a clear `403` JSON-RPC error.
7. `/sign-in` and `/consent` are guarded custom pages. The signed OAuth query is verified before rendering or resuming; tampered or unsigned requests return `400`. The pages escape untrusted client fields and send a strict CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer` and `no-store`.

Client registration in this deployment: `client_id_metadata_document_supported: true` and `registration_endpoint` are both advertised. In my live sign-in tests on 18 December 2026, both Claude and ChatGPT registered with Client ID Metadata Documents, not Dynamic Client Registration: D1 `oauthClient` shows Claude at `https://claude.ai/oauth/mcp-oauth-client-metadata` and ChatGPT at `https://chatgpt.com/oauth/client.json`, both with `clientDiscoveryId = cimd`. Dynamic Client Registration stays enabled only as the allowed fallback for older clients.

## Better Auth and D1 configuration

`src/auth.ts` configures Better Auth 1.7.30:

- `database: env.AUTH_DB` - D1 via the `AUTH_DB` binding.
- `baseURL` / `resource` - `https://learn-mcp-step-04.adil-mcp.workers.dev` and its `/mcp` URL; `BETTER_AUTH_URL` can override the origin for local dev.
- `secret` - read from the `BETTER_AUTH_SECRET` binding; startup fails if missing or shorter than 32 characters.
- `emailAndPassword: { enabled: true }` - sign-up/sign-in for this step.
- `disabledPaths: ["/token"]` - the OAuth provider is the only token issuer; the jwt plugin's old session-to-JWT endpoint is off.
- `jwt({ disableSettingJwtHeader: true })` - signing keys and JWKS for OAuth JWT access tokens.
- `mcp(...)` from `@better-auth/mcp` - the OAuth 2.1 provider and protected-resource metadata endpoint; no separate `oauthProvider()` is added.
  - `loginPage: "/sign-in"`, `consentPage: "/consent"`, `resource: RESOURCE_URI`.
  - `allowDynamicClientRegistration: true` and `allowUnauthenticatedClientRegistration: true` keep DCR as the fallback for older clients; CIMD remains preferred.
  - Access-token claims extension adds `orgId` from the session's `activeOrganizationId` only when the user still has a membership row for that company.
- `cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" })` from `@better-auth/cimd` - CIMD support. `src/oauth-network.ts` supplies a Workers `fetch` transport (Node `https`/`dns` are unavailable in Workers). It allows only HTTPS GET/HEAD to public-routable hosts, refuses redirects 301/302/303/307/308, and passes 304 Not Modified through so cached documents can be revalidated.
- `organization({ creatorRole: "admin" })` - companies and memberships with roles `admin` and `member`.
- `databaseHooks.session.create.before` - on a user's first session, creates a personal company (`<name>'s company`) and makes the user its `admin`; later sessions reuse their first membership and set it as `activeOrganizationId`.

Migration: `migrations/0001_better_auth_schema.sql` was generated for this plugin set and applied locally first, then remotely to D1 (`learn-mcp-step-04-auth`). The remote database now has 15 auth tables plus `d1_migrations`; no notes are stored there.

## Companies, roles and tenant isolation

- Identity comes only from the verified access token and D1 membership lookup, never from tool arguments, headers or shared module state. `AsyncLocalStorage` holds the per-request `env` and `identity`; a fresh `McpServer` is built for each request.
- Every note key is `org:<orgId>:user:<userId>:note:<noteId>`. `list_notes` and `resources/list` query only `org:<orgId>:user:<userId>:note:`.
- `get_note`, `delete_note` and `resources/read` look up the caller's own key. Another user's note (including a teammate in the same company) is reported as not found; `resources/read` returns protocol error `-32602` and reveals nothing about whether the note exists.
- `list_company_members` checks `identity.role === "admin"` inside the handler. A member gets `403 Forbidden: only company admins can list company members`; an admin sees only `userId` and `role` rows for their own `organizationId`. Because the role is read from D1 on every request, a promotion or demotion applies immediately without a new token.

## MCP surface

| Primitive | Name | Notes |
|---|---|---|
| Tool | `list_notes`, `get_note`, `create_note`, `delete_note` | Same notes behaviour as step 03, now scoped per user/company |
| Tool | `list_company_members` | Admin-only role check |
| Resource | `note://{id}` and template `note://{id}` | Returns `text/plain` note text; foreign/missing notes are not found |
| Prompt | `summarize_notes` with optional `tag` | Unchanged prompt message template |
| Notification | `notifications/resources/list_changed` | Sent on create/delete to open `subscriptions/listen` streams |

## Security review (summary)

Detailed checks are in `security-review.md`. Findings and fixes:

- **Fixed deployment bug:** deploy failed with `ZodLazy is not a constructor` because the bundle had separate `zod` and `zod/v4` entries. Added the Wrangler/esbuild alias `"alias": { "zod/v4": "zod" }` in `wrangler.jsonc` (the Wrangler equivalent of the README's Vite alias tip). Deploy then succeeded.
- **Fixed registration gap:** Better Auth leaves Dynamic Client Registration off by default. Enabled it as the fallback for older clients and added a test for discovery plus an unauthenticated public-client registration. CIMD stays preferred.
- Token validation, issuer/audience/expiry checks, signed OAuth queries, redirect URI/resource restrictions, consent-page escaping and headers, CIMD redirect refusal/304 pass-through, secret handling and CORS/CSRF behaviour are covered by tests (37 passing across 3 files) and live probes. No wildcard CORS header is sent; cross-origin cookie sign-out from an untrusted origin is rejected with `403`.

## Commands and deployment record

Run from `step-04-auth/`:

```powershell
npm test
npm run typecheck
npx wrangler d1 migrations apply AUTH_DB --local
npx wrangler d1 migrations apply AUTH_DB --remote --force
npx wrangler deploy
npx wrangler secret list
npx wrangler deployments list
```

- Dependencies were already installed in `node_modules` (including `better-auth@1.7.30`, `@better-auth/mcp`, `@better-auth/cimd`, `@better-auth/oauth-provider`, `@modelcontextprotocol/server@2.4.0`, `agents@0.36.0`, `wrangler@4.173.1`); nothing extra was needed for the required steps.
- `BETTER_AUTH_SECRET` was generated locally and set on the deployed Worker with Wrangler's encrypted secret upload. It is not in the repository, was not printed, and `wrangler secret list` shows only `BETTER_AUTH_SECRET`.
- Latest deployment: Worker `learn-mcp-step-04`, version `4d589c5e-0c49-455e-8644-98f6cdc59899`, deployed 18 December 2026.
- Earlier step Workers and storage were left untouched.

## What was verified live (18 December 2026)

| Check | Result |
|---|---|
| Browser status page `GET /mcp` with `Accept: text/html` | `200`, HTML names `learn-mcp-step-04` and sign-in requirement |
| `POST /mcp` with no token | `401`, `WWW-Authenticate` points to `/.well-known/oauth-protected-resource/mcp`; `Access-Control-Expose-Headers: WWW-Authenticate`; JSON-RPC `-32000` |
| `POST /mcp` with malformed bearer token | `401`, `WWW-Authenticate` includes `error="invalid_token"` |
| Protected-resource metadata (both paths) | `200`, resource is this `/mcp` URL, authorization server is `.../api/auth` |
| Authorization-server and OpenID metadata | `200`, issuer/endpoints, PKCE `S256`, CIMD supported |
| Authorization-server metadata registration support | `registration_endpoint` = `.../api/auth/oauth2/register` (DCR fallback) |
| JWKS | `200` with one key; remote D1 has 15 auth tables and 1 JWKS key |
| Sign-in page | `200`, email/password fields, CSP present |
| Trailing slash `/mcp/` | `308` redirect to `/mcp` |
| CORS preflight probe with untrusted origin | no `Access-Control-Allow-Origin` or credentials header |
| Local automated checks | `npm test`: 37/37 pass; `npm run typecheck`: clean |

## Optional SSO and Enterprise-Managed Authorization

Optional instruction 9 was not enabled. `@better-auth/sso@1.7.30` is available, but real SSO needs a test identity provider account (for example Okta developer or Microsoft Entra ID) and provider credentials, which the learner must create/approve in their own account. It is not on the Step 04 submission checklist.

- **SSO** signs a person in through their company's OIDC or SAML identity provider so our auth server trusts the company identity and creates a normal session. The connector still uses our OAuth flow, and our server still applies its own company/role rules.
- **Enterprise-Managed Authorization (EMA)** is an MCP extension for agent access without a fresh consent click for every app. The company's identity provider issues an ID-JAG (Identity Assertion JWT Authorization Grant) to the AI app; our auth server would validate the ID-JAG against the identity provider's published keys, issuer, audience/resource and expiry, map its subject (and email for existing accounts) to a user and company, then issue our own access token. Our authorization rules still apply.
- **ID-JAG support status:** installed Better Auth 1.7.30 has no built-in ID-JAG grant or plugin. There is an upstream feature request (better-auth/better-auth issue 10338) and a separate third-party package, but per the step instruction ID-JAG was not built because Better Auth itself does not support it yet.

## Submission tasks completed

- Connected `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp` in Claude and ChatGPT, signed in, allowed consent, and created and listed my own notes. Screenshots are in this folder (see "Screenshots" below).
- Recorded the milestone project defence video (3 min 31 s, my voice) and linked it in the "Project defence" section below.
- Updated the bootcamp Google Form response on 18 December 2026 with fork URL `https://github.com/M-Adil1234/learn-mcp`, last step `04`, live URL `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp`, and the defence link (learner confirmed).
- Committed and pushed the screenshots and this notes update, then tagged `step-04-done` and pushed the tag.

## Project defence (milestone 1)

Defence video: https://www.youtube.com/watch?v=PnbN3ZUu4vs (3 min 31 s, my voice, opens without signing in).

## Screenshots

Screenshots captured from the deployed server: `claude.png` (Claude listing and reading my Karachi Foods note), `claude-sign-in.png` (Claude consent page), `claude-create-note.png` (Claude creating the note), `chatgpt.png` (ChatGPT listing my saved notes), `chatgpt-sign-in.png` (ChatGPT consent page), `chatgpt-create-note.png` (ChatGPT confirming the note was saved), and `chatgpt-notes-total.png` (ChatGPT showing both notes and the Adil MCP connector).

## Secrets

No secrets are committed. `.dev.vars` and `.dev.vars.*` are gitignored (except `.dev.vars.example`, which contains only a placeholder). The production `BETTER_AUTH_SECRET` is stored as an encrypted Cloudflare Worker secret; the local test secret exists only in `vitest.config.ts` for tests. No keys, tokens, passwords or form responses are in this folder.

## Reflection

- What I learned: OAuth 2.1 makes the notes server a protected resource, and Better Auth with D1 handles discovery, sign-in, consent and tokens while each request still gets its identity from the verified token and a fresh D1 role lookup.
- What was hard, and how I got past it: deploying hit the Zod duplicate-module error and Better Auth's default-off client registration; I fixed the bundling with the `zod/v4` alias, enabled Dynamic Client Registration only as a fallback behind CIMD, and proved both flows with tests and live checks.
- What I will learn next on my own: how the same user and company context can protect relational data in Step 05 with Neon, and how single sign-on and enterprise-managed authorization add company identity on top of this OAuth foundation.
