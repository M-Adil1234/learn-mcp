https://learn-mcp-step-09.adil-mcp.workers.dev/mcp

# Step 09 - Generative UI with MCP Apps

## What this step builds

Step 08's multi-tenant sales server with interactive React widgets rendered
inside Claude and ChatGPT through the standard MCP Apps extension:

- **OrdersTable** linked to `list_orders`
- **SalesChart** linked to `get_sales_summary`
- **OrderForm** linked to `open_order_form` and `create_order`, and it calls
  `create_order` back through the host from inside the widget

The server keeps its text answers behind every widget, so clients that do not
render MCP Apps still get a useful reply. Step 09 has its own Worker and
Cloudflare resources, so Steps 01-08 keep running unchanged.

| Part | Where it lives |
|---|---|
| Worker | `learn-mcp-step-09` (secrets `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`; no Neon connection strings in the deployed Worker) |
| Users, sessions, companies, roles, invitations, OAuth | D1 `AUTH_DB` = `learn-mcp-step-09-auth` (`fc04f07b-91f0-460b-929b-e139c5c443d3`), migrations `0001_better_auth_schema.sql` and `0002_tenants.sql` |
| Tenant registry and live companies | D1 `tenants`: `stockroom-demo` (`shared`, `HYPERDRIVE`), `stockroom-enterprise` (`enterprise`, `HYPERDRIVE_ENTERPRISE`) |
| Shared-tier business data | Neon `step-09` branch via Hyperdrive `learn-mcp-step-09-db` (`cedebe6f722c4f0da224dcd62efa18bb`, binding `HYPERDRIVE`, caching disabled) |
| Enterprise-tier business data | Neon `step-09-enterprise` branch via Hyperdrive `learn-mcp-step-09-enterprise-db` (`b2c07ef3e2aa41a2b93d05d0ae805bf9`, binding `HYPERDRIVE_ENTERPRISE`, caching disabled) |
| Settings cache | Workers KV `CACHE` = `learn-mcp-step-09-cache` (`55f78f03556a43e294d0682b94908cb4`), keys `org:<orgId>:settings` |
| Embeddings | Workers AI binding `AI`, model `@cf/baai/bge-m3` (1,024 dimensions) |
| Widget source | `widgets/orders-table.tsx`, `widgets/sales-chart.tsx`, `widgets/order-form.tsx`, `widgets/shared.tsx`, `widgets/theme.css` |
| Widget build | `scripts/build-widgets.mjs`, run by `npm run build:widgets` and before `dev`, `build` and `deploy` |
| Generated widget resources | `src/widgets/orders-table.html.gz.b64`, `sales-chart.html.gz.b64`, `order-form.html.gz.b64` |
| Tests | `test/widgets.test.ts`, updated `test/sales.test.ts`, plus the Step 08 worker and database suites |

## Widget build

The widgets are ordinary React components bundled with esbuild. Each build:

1. Bundles the widget's `.tsx` entry, React and the widget code into one
   minified browser IIFE.
2. Inlines the official `@modelcontextprotocol/ext-apps/app-with-deps` browser
   bundle, rewriting its final ESM export to `globalThis.ExtApps`. Nothing is
   loaded from a CDN, so the widget needs no external network access and works
   under the host's iframe sandbox.
3. Inlines the shared `widgets/theme.css`.
4. Compresses the finished HTML with gzip and stores it as base64 in
   `src/widgets/<name>.html.gz.b64`.

`src/index.ts` imports the three packed strings and decompresses a widget once
per isolate when its `ui://` resource is read. Keeping the packed strings in the
bundle instead of the raw ~500 KB HTML files reduced the deployed Worker bundle
from ~3.9 MB to ~3.0 MB; the larger bundle was hitting Cloudflare's cold-start
CPU limit on the first sign-in request after an isolate was evicted.

Run it directly with:

```powershell
npm run build:widgets
```

## UI resources and tool linkage

Three `ui://` resources are registered with `registerAppResource` and served
with `mimeType: "text/html;profile=mcp-app"` and `_meta.ui.prefersBorder: false`
plus an empty CSP allow-list:

| Resource URI | Widget | Linked tools |
|---|---|---|
| `ui://stockroom/orders-table.html` | `OrdersTable` | `list_orders` |
| `ui://stockroom/sales-chart.html` | `SalesChart` | `get_sales_summary` |
| `ui://stockroom/order-form.html` | `OrderForm` | `open_order_form`, `create_order` |

Tools are registered with `registerAppTool` and point at their resource through
the standard `_meta.ui.resourceUri` field. No Claude-only or ChatGPT-only APIs
are used.

The tool descriptions tell the model which screen to choose:

- `list_orders`: show/browse/search/list orders (Orders Table).
- `get_sales_summary`: sales charts, revenue trends, top products or customers
  (Sales Chart).
- `open_order_form`: create/place/enter/add a new order or open an order form
  (Order Form).
- `create_order`: create an order when all ids are already known; also renders
  the Order Form confirmation.

`open_order_form` is a new read-only tool that returns the signed-in company's
customers and products with current prices. The widget uses those options to
fill the form and calls `create_order` through `app.callServerTool`.

## Widget runtime, theming and safety

Each widget uses only the standard `@modelcontextprotocol/ext-apps` browser
APIs:

- Creates `App` with `{ autoResize: true }` and sets `ontoolresult`,
  `ontoolinput` and `onhostcontextchanged` before calling `connect()`.
- Reads `structuredContent` first and falls back to parsing the first text
  content block as JSON; tool errors (`isError`) are shown in the widget.
- Applies host theme variables with `applyHostStyleVariables`, toggles a
  `.dark` class from `getHostContext()?.theme`, listens for host context
  changes, uses CSS variable fallbacks, and respects safe-area insets.
- Keeps the background transparent and has no external requests.
- Renders all business data as React text (no `innerHTML`), uses semantic
  table/form/fieldset markup, labelled controls, `aria-label`, `role="alert"`
  and `role="status"` messages, and visible keyboard focus styles.
- Shows loading, empty, validation-error, server-error and success states.
- Keeps payloads small: `list_orders` returns at most 50 orders per page and
  `get_sales_summary` returns compact grouped rows.
- The Order Form shows the created order, a confirmation table, and an optional
  "Create another order" button that calls `open_order_form` again.

## Tenant isolation

Widgets themselves never receive a company id or token. Every tool the widget
or the model calls goes back through the MCP server, where `requireTenant()` and
`forTenant()` derive the company from the signed-in token and re-check
membership on every call.

`open_order_form` queries only `WHERE org_id = $1`, and `create_order` validates
the customer and products against the caller's company before inserting. The
`open_order_form` input schema is a strict empty object, so an extra `org_id` is
rejected before the handler runs.

Live checks against `learn-mcp-step-09` on 2026-12-24:

- `resources/list` shows the three `ui://` resources with
  `text/html;profile=mcp-app`; `resources/read` returns the self-contained HTML.
- Both stockroom accounts can call `open_order_form`; each gets its own
  company's 6 customers and 8 products.
- Demo and enterprise share the same seeded customer/product ids (both branches
  were copied from the Step 08 seed), so a cross-company id still resolves only
  against the caller's own rows. The demo order
  `ORD-MY1VTKQF-1F9C0A` and enterprise order `ORD-MY1VTJZM-F9CEFF` created
  during the smoke test were each visible only in their own company's
  `list_orders` result (23 older seeded orders were shared; the two new orders
  were not).
- `open_order_form` with an extra `org_id` returned `isError: true`.

## Test checklist for Claude and ChatGPT

Use these prompts and checks after connecting the deployed server to each
client. Screenshots of one rendering widget in each client are saved as
`claude.png` and `chatgpt.png`.

### Rendering

- [ ] Ask **"Show me the latest 10 orders for Ayesha Khan"**. The model calls
      `list_orders` and the Orders Table renders with order ids, dates,
      customers, line items, totals and matching-order summary.
- [ ] Ask **"Show me monthly sales revenue as a chart"**. The model calls
      `get_sales_summary` with `groupBy: "month"` and the Sales Chart renders
      bars, total revenue, row count and largest value.
- [ ] Ask **"Show my top products by revenue"**. The model calls
      `get_sales_summary` with `groupBy: "product"` and the chart switches to
      product labels.
- [ ] Ask **"Open the order form so I can create a new order"**. The model
      calls `open_order_form` and the Order Form renders customer and product
      selects.
- [ ] In a client or model response that does not render the widget, confirm
      the same tool still returns a readable text answer.

### Theming and layout

- [ ] Toggle the client between light and dark mode while a widget is open.
      The widget follows the host theme (background, text, borders, bars) and
      does not show a hard-coded white box.
- [ ] Resize the chat/window. The widget resizes without horizontal clipping;
      on a narrow width the table scrolls horizontally and form rows stack.
- [ ] Check the widget uses the chat font and fits inside the host's frame
      without double borders.

### Tool callbacks

- [ ] In the Order Form, choose a customer, choose a product, set quantity to
      `2`, and click **Create order**. The widget calls `create_order` through
      the host, shows the "Order confirmed" state with the new order id and
      line items, and the model sees the new order context.
- [ ] Click **Create another order**. The form reloads its options through
      `open_order_form` and can submit another order.
- [ ] Ask for an order with a missing or wrong customer/product id; confirm the
      model receives a clear recoverable error and the widget stays usable.

### Error states

- [ ] Submit the Order Form without choosing a customer; a clear validation
      error appears and no tool call is made.
- [ ] Enter quantity `0` or `1001`; the widget rejects it with a readable
      message.
- [ ] If a tool returns `isError`, the widget shows an error state instead of
      a blank panel; if a client does not send `structuredContent`, the widget
      still parses the text JSON fallback.
- [ ] Disconnect or use an expired session; confirm tool calls fail cleanly and
      no data from another company is shown.

### Portability notes

- Both clients receive the same `ui://` resources and the same tool metadata;
  the widget uses no `window.openai` or Claude-specific calls.
- Claude and ChatGPT may differ in how they size the iframe, when they send the
  first `tool-result` notification, and whether they expose optional features
  such as `updateModelContext`. The widget treats `updateModelContext` as
  optional and waits for `tool-result` without assuming a fixed height.
- If a host does not render MCP Apps, the model still has the text content and
  `structuredContent` fallback.

## Commands

```powershell
# From step-09-generative-ui-mcp-apps
npm install
npm run build:widgets
npm run typecheck
npm test
npm run deploy
```

## Submission checklist

- [x] Fork synced with the bootcamp repo.
- [x] All Step 09 code is in `step-09-generative-ui-mcp-apps/`.
- [x] No secrets committed: `.dev.vars.example` only, `.dev.vars` and
      `.cloudflare/` ignored.
- [x] Deployed to own Cloudflare account; `/mcp` URL works.
- [x] Tenant isolation: widgets show only the signed-in company's data, and
      every widget tool call re-checks the caller's company.
- [x] Works in claude.ai or Claude Desktop (`claude.png`).
- [x] Works in ChatGPT custom MCP server (`chatgpt.png`).
- [x] Screenshots `claude.png` and `chatgpt.png` committed in this folder,
      showing a React widget rendering in the chat in Claude and ChatGPT.
- [x] NOTES.md starts with this step's live `/mcp` URL.
- [x] NOTES.md ends with three reflection lines.
- [x] Tagged `step-09-done` and pushed.
- [ ] Google Form updated with the fork URL
      `https://github.com/M-Adil1234/learn-mcp`, last step `09`, and Step 09
      live URL `https://learn-mcp-step-09.adil-mcp.workers.dev/mcp`.

## Reflection

I learned how MCP Apps turns a tool result into a real React screen through a `ui://` resource, a tool-to-resource link, and host messaging, while keeping a text answer as the fallback for clients without widgets.
The hardest part was making the self-contained widget bundles fit Cloudflare's cold-start CPU limit and still pass theming, error handling and tenant checks; I got past it by compressing the packed widgets, decompressing them on demand, and testing the server, database and live OAuth flows layer by layer.
Next, I want to learn how to compose screens from approved UI parts and how to test widget accessibility and portability across more MCP hosts.
