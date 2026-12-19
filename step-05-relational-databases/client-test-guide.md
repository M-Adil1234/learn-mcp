# Step 05 — client test guide (Claude and ChatGPT)

Live endpoint: `https://learn-mcp-step-05.adil-mcp.workers.dev/mcp`

Step 05 is not a defence step, so no video is needed. The checklist needs two screenshots in this folder: `claude.png` and `chatgpt.png`. Each should show the model **explaining the schema** and **answering a business question** from the new sales tools.

## Before you start

1. Connect the live `/mcp` URL in Claude (claude.ai or Claude Desktop) and in ChatGPT (custom MCP server) using your own account. Sign in through the MCP client's sign-in flow. Your first sign-in creates your personal company in the new `learn-mcp-step-05-auth` D1 database.
2. Give your company the demo sales data so the tools have something to answer. After signing in, find your company's org id and run, from `step-05-relational-databases/`:

   ```powershell
   npm run seed -- <your-company-org-id>
   ```

   Your org id is in the `organization` table in D1 (`npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT id, name FROM organization"`), or it is the `orgId` claim inside an access token. The demo company id `demo-company` is refused on purpose.

3. Approve the tools when the client asks. You should see `describe_schema`, `answer_business_question`, `compare_designs` and `list_company_members`.

## Prompts

Use these in a **new chat** in Claude, then repeat in ChatGPT:

1. **Schema explanation**
   > Use describe_schema to explain the sales database: list each table, its primary key, unique keys and foreign keys, and how the tables relate. Mention where org_id appears in the keys and why.

2. **Business question 1**
   > Using answer_business_question, what was the monthly revenue for each month? Present it as a short table and point out the best month.

3. **Business question 2**
   > Which products brought in the most revenue? Then show me the customers who spent the most.

4. **Business question 3**
   > Show me revenue by category and the average order value.

5. **Why normalization matters**
   > Compare the flat spreadsheet and the normalized tables for monthly revenue with compare_designs. Why do the October, November and December totals differ, and why did the old spreadsheet give one customer two different cities?

Expected highlights with the demo data:

- 12 months of revenue (`monthly_revenue`) and 12 monthly unit totals.
- Top product by revenue: **Enterprise Plan** (`1996.00`, 4 units).
- Top customer by revenue: **Ayesha Khan** (`1404.00`).
- `compare_designs monthly_revenue`: **3 differences** (`2025-10`, `2025-11`, `2025-12`) caused by the three multi-value flat rows (`ORD-1020`, `ORD-1021`, `ORD-1026`); Ayesha Khan appears with two cities (Karachi and Lahore); Pro Plan appears at two prices (129.00 and 149.00).

## Screenshots to capture

- `claude.png` — Claude's reply showing the schema explanation and a business answer (for example monthly revenue or top products) in the same conversation.
- `chatgpt.png` — the same two things in ChatGPT.

Crop out anything private (emails, account menus, sidebars) before committing. If a conversation is long, take extra screenshots with clear names such as `claude-schema.png` and `chatgpt-products.png`; the two required files must still be named `claude.png` and `chatgpt.png`.

## If something fails

- **401 or sign-in loop:** check the URL ends in `/mcp` with no trailing slash, and that the client supports OAuth (or CIMD) like it did in Step 04.
- **Empty business answers:** the schema tool works for everyone, but business answers only show rows for your signed-in company. Run the seed command above with your org id.
- **`Could not query the sales database`:** the Worker secret `NEON_DATABASE_URL` is missing or the Neon project is asleep/unavailable. Check the secret with `npx wrangler secret list` and the Neon project in the console.
