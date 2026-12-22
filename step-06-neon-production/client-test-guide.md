# Step 06 client test guide

Live MCP endpoint: `https://learn-mcp-step-06.adil-mcp.workers.dev/mcp`

Step 06 has its own Worker (`learn-mcp-step-06`) and its own D1 database
(`learn-mcp-step-06-auth`). Steps 01–05 are unchanged.

## Before the first client test

1. Add the server in Claude (custom connector) and in ChatGPT (custom MCP
   server) with the URL above. Both clients will open the sign-in page.
2. Create/sign in with your account. The first sign-in creates a personal
   company in the new Step 06 D1 database.
3. Find the new company id and copy the demo sales data into it once (run these
   from `step-06-neon-production/`):

   ```powershell
   npx wrangler d1 execute learn-mcp-step-06-auth --remote --command "SELECT id, name FROM organization"
   npm run seed:prod -- <your-step-06-company-org-id>
   ```

   The seed script sets `app.tenant_id` for its transaction and copies the demo
   company's rows into your company. If a client cached an empty first result,
   ask it to list orders again after seeding.

## Prompts for Claude and ChatGPT

**Paging and creating an order (required screenshot prompt):**

> List my first page of orders with a small limit, then fetch the next page with
> the returned cursor. After that, create a new order for the customer shown on
> the first order, using one unit of a product shown in that order, dated today.

The answer should show two different pages of orders (with `nextCursor`) and a
new order id with its line item and total. Take the screenshot with the private
sidebar/account area cropped out and save it as `claude.png` or `chatgpt.png` in
this folder.

**Summary prompt:**

> Give me a compact sales summary by month, then a summary by product for the
> last three months of 2025. Keep it short.

**Security / recovery prompt (optional):**

> Try to create an order for a customer id that does not exist and explain the
> error. Then list orders for another company; tell me what you see.

## How to confirm requests went through Hyperdrive

- The deployed Worker has **no** `NEON_DATABASE_URL` secret and no direct
  Postgres connection string. Its only database path is the `HYPERDRIVE`
  binding (`env.HYPERDRIVE.connectionString` in `src/index.ts`), so any tool
  result proves the request reached Neon through Hyperdrive.
- Check the config and confirm query caching is off:

  ```powershell
  npx wrangler hyperdrive get f4411a927a03495689a2728c4e025bef
  ```

  It should show `learn-mcp-step-06-db`, origin host
  `ep-little-firefly-bi8tv57c.c-5.ap-southeast-1.aws.neon.tech`, user
  `mcp_connector`, and `"caching": { "disabled": true }`.
- Watch live Worker requests while you run a prompt:

  ```powershell
  npx wrangler tail learn-mcp-step-06 --format pretty
  ```

  Each MCP tool call appears as a Worker request. Logs contain only safe error
  names/codes, never rows, query values or connection strings.
- Cloudflare dashboard → **Workers & Pages → Hyperdrive →
  `learn-mcp-step-06-db`** shows the connection metrics for the config.

## Environment summary

| Environment | Neon branch | Compute host | Role used by |
|---|---|---|---|
| Production | `step-06` | `ep-little-firefly-bi8tv57c` | Worker via Hyperdrive (`mcp_connector`) |
| Local development | `dev` (child of `step-06`) | `ep-mute-recipe-bivtl9ca` | `npm run dev` via local Hyperdrive string (`mcp_connector`) |

The owner role (`neondb_owner`) is used only by migrations, the seed script and
the throwaway test-database setup. The Worker connects as `mcp_connector`, which
has `NOBYPASSRLS`, no schema-change rights and no `TRUNCATE`.
