# Step 07 client test guide

Live MCP endpoint: `https://learn-mcp-step-07.adil-mcp.workers.dev/mcp`

Step 07 has its own Worker (`learn-mcp-step-07`), D1 database
(`learn-mcp-step-07-auth`), KV namespace (`learn-mcp-step-07-cache`) and two
Hyperdrive configs (`learn-mcp-step-07-db` → `HYPERDRIVE` shared database,
`learn-mcp-step-07-enterprise-db` → `HYPERDRIVE_ENTERPRISE` dedicated
enterprise database). Steps 01–06 are untouched.

## Before the first client test

You need **two different accounts** (different companies). Because the server
sends no email, use an email address you can read and verify in D1 yourself.

1. Add `https://learn-mcp-step-07.adil-mcp.workers.dev/mcp` as a custom MCP
   connector in Claude and in ChatGPT.
2. Connect and sign in (or create account) as **user A** (`a@…`). The first
   sign-in creates a personal company in the Step 07 D1 database and makes A
   its admin.
3. Connect and sign in as **user B** (`b@…`), a different email address, in a
   private window or after removing/adding the connector. B gets a separate
   personal company.
4. Find both company ids and seed the demo sales data into **each** company on
   the shared production database (run from `step-07-multi-tenancy/`):

   ```powershell
   npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "SELECT o.id, o.name, m.role, m.userId, u.email FROM organization o JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId"
   npm run seed:prod -- <userA-org-id>
   npm run seed:prod -- <userB-org-id>
   ```

   Check the registry rows (both start on the shared tier):

   ```powershell
   npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "SELECT org_id, tier, database_binding FROM tenants ORDER BY org_id"
   ```

### Optional: promote user B's company to the enterprise database

For a live demonstration of routing to a dedicated database:

```powershell
npm run seed:prod -- <userB-org-id> --enterprise
npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "UPDATE tenants SET tier = 'enterprise', database_binding = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = '<userB-org-id>'"
```

Reconnect user B in the client afterwards (a new OAuth flow is needed). B's
orders and settings now come from the `step-07-enterprise` Neon branch while
A's still come from the shared `step-07` branch.

## Prompts for Claude and ChatGPT

Run each prompt signed in as the stated user in **both** Claude and ChatGPT.

**1. Two users in different companies see only their own data:**

> As user A: "List my companies with my role and tier, read my company
> settings, then list my five most recent orders."

> As user B (separate connection/sign-in): "List my companies with my role and
> tier, read my company settings, then list my five most recent orders."

Each answer must show only that user's company name, org id, settings and
orders. The five order ids for A and B must be different. `list_my_companies`
should list only that user's company and explain that reconnecting switches
company.

**2. Cross-company order id is refused:**

Copy an order id from user B's listing (`ORD-…` or the created id). Signed in
as **user A**, ask:

> "Read order `<order-id-from-user-B>` and use the order review prompt for it."

The tool/resource/prompt must fail with "Order not found for this company."
You can also ask A to "Review order `<B-order-id>`" or to "Use a resource
`sales://orders/<B-order-id>`". Then do the reverse (A's order id while signed
in as B). It must never return the other company's order.

**3. Changes settings as a member (refused) and as an admin (allowed):**

- As **admin A** (in Claude): "Invite `<member-email>` to my company as a
  member." The `invite_member` tool returns an invitation id and an
  `acceptUrl` under `https://learn-mcp-step-07.../accept-invitation?id=…` and
  says no email was sent.
- In a private browser, open the accept link. It redirects to `/sign-in`; use
  "Create account" with exactly `<member-email>` and a password.
- Verify the account's email in D1 (the demo sends no email):

  ```powershell
  npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = '<member-email>'"
  ```

- Reopen the accept link. The page shows the company name and role; click
  **Accept invitation**. You are now a `member` of A's company (and also still
  admin of your own personal company).
- Remove and re-add/reconnect the connector in Claude/ChatGPT signed in as
  `<member-email>` so the new token speaks for A's company.
- As the **member**: "Change my company settings: currency EUR." → refused
  with `403 Forbidden: only company admins can update company settings…`.
- As **admin A**: "Change my company settings: currency EUR, fiscal year
  starts month 7, sales threshold 10000." → succeeds and `get_company_settings`
  shows the new values.
- Optional removal: as admin A, "List company members, then remove the
  membership id of `<member-email>`." Then the member's next tool call is
  refused ("You are not a member of this company"), even before the token
  expires.

**4. Switching companies by reconnecting (user in two companies):**

Signed in in the browser as the member (who belongs to A's company and their
own personal company), open:

`https://learn-mcp-step-07.adil-mcp.workers.dev/companies`

The page lists both companies with role and tier. Click **Use this company**
next to the other company. It confirms "Reconnect your AI app…". Disconnect
and reconnect the connector in Claude/ChatGPT (sign in again, allow consent).
`list_my_companies` then marks the other company as active and its orders are
the empty personal company's orders. Switch back and reconnect to see A's
orders again. Old tokens keep their original company.

**5. Optional enterprise tier check:** after promoting B as above, ask B for
`get_company_settings` and `list_orders`; they show B's enterprise database
settings and orders (including anything B created while on enterprise). A's
answers remain unchanged.

## How to confirm which database each company's queries reached

- **Registry (control plane):**

  ```powershell
  npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "SELECT t.org_id, o.name, t.tier, t.database_binding FROM tenants t JOIN organization o ON o.id = t.org_id ORDER BY o.name"
  ```

  `shared` pairs with `HYPERDRIVE`; `enterprise` pairs with
  `HYPERDRIVE_ENTERPRISE`.

- **Hyperdrive configs (no caching):**

  ```powershell
  npx wrangler hyperdrive list
  npx wrangler hyperdrive get 48969417a94c47ca924dfaa5d01b1ce7   # learn-mcp-step-07-db, shared branch
  npx wrangler hyperdrive get 3f9dc5db0dfc40ddac5d1d5303ab0455   # learn-mcp-step-07-enterprise-db, enterprise branch
  ```

  Each has a different Neon origin host (shared `step-07` branch vs
  `step-07-enterprise` branch), user `mcp_connector`, and
  `"caching": { "disabled": true }`.

- **Neon SQL editor (or `psql` with your owner URL, never committed):** open
  branch `step-07` and run
  `SELECT org_id, currency, fiscal_year_start_month, sales_threshold FROM public.company_settings ORDER BY org_id;`
  and `SELECT org_id, COUNT(*) FROM public.orders GROUP BY org_id;`. Company A's
  row appears there. Switch to branch `step-07-enterprise` and run the same
  queries: promoted company B's row/orders appear there, not in the shared
  branch.

- **Tests:** `npm test` includes `test/tenancy/tenancy.test.ts`, which proves
  the same routing on throwaway shared and enterprise databases (and drops
  them after).

## Screenshots

Save cropped screenshots as `claude.png` and `chatgpt.png` in this folder.
Each should show two users in different companies seeing only their own data
and a cross-company request being refused, with private sidebar/account areas
cropped out.
