# Step 04 - Security Review

**Reviewed:** 18 December 2026
**Scope:** `src/auth.ts`, `src/index.ts`, `src/oauth-network.ts`, `src/pages.ts`, `wrangler.jsonc`, tests, deployed Worker `learn-mcp-step-04` (version `4d589c5e-0c49-455e-8644-98f6cdc59899`).

## Checks and evidence

| Area | What was checked | Result |
|---|---|---|
| Token validation | `requireMcpAuth` verifies signature against local JWKS, issuer, audience (`/mcp`), expiry and `azp`. Missing, malformed and one-byte-tampered tokens return `401` with `WWW-Authenticate`; error is JSON-RPC `-32000`. | Pass (tests + live probe) |
| Token claims | Token carries `sub` and `orgId`; role is not trusted from token. Missing `orgId` and removed membership return `403`. | Pass (tests) |
| Role enforcement | `member` role is queried from D1 on every `/mcp` request; `list_company_members` checks `admin` inside the handler and returns a clear 403-style tool error to members. | Pass (tests) |
| Tenant isolation | KV keys are `org:<orgId>:user:<userId>:note:<id>`. List queries only that prefix; get/delete of another user's note reports not found; another user's `resources/read` returns `-32602`. Teammates in one company also have separate user prefixes. | Pass (tests) |
| Resource and redirect URIs | Authorization requests for a resource other than this `/mcp` URL fail with `invalid_target`. Redirect URIs are validated by Better Auth. Consent page displays redirect URI/website safely and never makes a redirect target from untrusted input. | Pass (tests) |
| OAuth query integrity | `/sign-in` and `/consent` verify the signed OAuth query with the auth secret before rendering/resuming; tampered or unsigned queries return `400`. | Pass (tests) |
| XSS and page headers | Client metadata, redirect URI, scopes and claim names are escaped; website is an https-only hardened link; CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `no-store` are set. | Pass (tests + live probe) |
| CIMD transport | Custom Worker fetcher allows HTTPS GET/HEAD to public-routable hosts only; refuses 301/302/303/307/308, cancels their bodies and throws; passes 304 Not Modified with validators; honours abort signal. | Pass (tests) |
| CORS and CSRF | No wildcard `Access-Control-Allow-Origin` is sent. Cross-origin cookie `POST /api/auth/sign-out` from an untrusted origin is rejected with `403` and the session remains valid; `/mcp` exposes `WWW-Authenticate`. Live preflight to an auth endpoint had no allow-origin or allow-credentials header. | Pass (tests + live probe) |
| Secrets | `BETTER_AUTH_SECRET` is read from the Worker binding and must be at least 32 characters. `.dev.vars` is gitignored; `.dev.vars.example` has only a placeholder. Production secret is an encrypted Cloudflare secret and was not printed. No secret or token is in git. | Pass (config + `wrangler secret list`) |
| Dependencies and build | Deploy failed with `ZodLazy is not a constructor`; fixed with Wrangler alias `"zod/v4": "zod"`. No other duplicate runtime issue observed. | Fixed and deployed |

## Findings fixed

1. **Zod duplicate entry built by Wrangler esbuild** - added `"alias": { "zod/v4": "zod" }` to `wrangler.jsonc`. This is the Wrangler equivalent of the README's Vite `resolve.alias` tip. Deployment then passed its startup validation.
2. **Dynamic Client Registration was disabled by Better Auth default** - enabled `allowDynamicClientRegistration` and `allowUnauthenticatedClientRegistration` on `mcp()` as the fallback for older clients. CIMD remains advertised and preferred. Added tests that both are advertised and that an unauthenticated public DCR request succeeds without enabling `client_credentials`.

## Residual notes (not checklist blockers)

- Email verification is not enabled because the step uses simple email/password accounts and no email sender is configured. Passwords are handled by Better Auth; use a real email service before production.
- Unauthenticated DCR is intentionally open as the spec's fallback; public registrations cannot use client credentials, and users still approve each connection on the consent page with PKCE required.
- Optional `@better-auth/sso` is not configured; it needs a test identity provider account. See `NOTES.md`.

## Commands used to verify

```powershell
npm test          # 3 files, 37 tests passed
npm run typecheck # exit 0
npx wrangler secret list
npx wrangler deployments list
npx wrangler d1 migrations list AUTH_DB --remote
node probe-step04.mjs  # live HTTP checks described in NOTES.md
```
