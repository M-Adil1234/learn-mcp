https://learn-mcp-step-05.adil-mcp.workers.dev/mcp

# Step 05 — Relational Databases and Normal Forms with Neon

## What this step builds

Stockroom's customers want to ask business questions about their sales ("who bought the most last month?"), and their history arrives as one messy spreadsheet. This step gives the MCP server a real relational business database in **Neon Postgres**, normalized through 1NF, 2NF and 3NF, with three read-only tools on top. The KV notes tools and the `NOTES` binding from steps 2–4 are gone; sign-in data stays in D1.

| Part | Where it lives now |
|---|---|
| Users, sessions, companies, roles, OAuth | D1 `AUTH_DB` (same Better Auth setup as Step 04) |
| Business data (sales) | Neon Postgres via `pg` (node-postgres); Hyperdrive comes in Step 06 |
| Worker | `learn-mcp-step-05` (new Worker, own D1 `learn-mcp-step-05-auth`, own secrets, so Steps 01–04 keep working) |
| Tools | `describe_schema`, `answer_business_question`, `compare_designs`, plus the admin-only `list_company_members` from Step 04 |

The server connects with a short-lived `pg` Client per tool call. Every Client gets an `error` listener before `connect()`, so a dropped connection is logged instead of crashing the request as an unhandled error (`src/db.ts`).

**Neon setup:** project `learn-mcp-step-05` (`little-tree-81113553`) in `aws-ap-southeast-1`, with branch `step-05` used by the deployed Worker and a `dev` branch created from it for experiments. The Worker and local `.dev.vars` use the unpooled `step-05` connection string, stored as the `NEON_DATABASE_URL` secret, never in git.

## The flat spreadsheet: `staging.flat_sales`

Migration `001_staging_flat_sales.sql` creates `staging.flat_sales`: 31 rows for the demo company (`demo-company`), one row per order line for a year of sales. Each row repeats the customer's name, email and city, and the product's name, category and price. Three rows (`ORD-1020`, `ORD-1021`, `ORD-1026`) put several products and categories in one cell.

The flat table shows the three anomalies:

- **Update anomaly:** customer details are copied on every order line. Ayesha Khan appears as both Karachi and Lahore, so changing a city means finding and updating every row — and the flat data already disagrees with itself.
- **Insert anomaly:** a new product or category cannot exist in this table without an order line, and its details must be repeated on every line.
- **Delete anomaly:** deleting the last order line for a customer or product also deletes the only copy of its details.
- **Multi-value cells:** `Starter Plan, Analytics Add-on` in one cell breaks 1NF and makes totals and lookups unreliable.

## Normalizing one form at a time

### 1NF — one value per cell, no repeating groups

- **Rule:** every cell holds a single atomic value, and there are no repeating groups.
- **What breaks it:** `product_name` and `category_name` in `staging.flat_sales` hold comma-separated values on three rows (`ORD-1020`, `ORD-1021`, `ORD-1026`).
- **Migration `002_normalize_1nf.sql`:** creates `staging.sales_1nf` with `CHECK` constraints that refuse commas in `product_name`, `category_name` and `customer_name`. It copies only the atomic rows (28 rows). The three multi-value rows stay in `staging.flat_sales` so `compare_designs` can show the difference.

### 2NF — every fact depends on the whole key

- **Rule:** in a table with a composite key, every non-key column depends on the whole key, not just part of it.
- **What breaks it:** an order line is identified by `(order_id, product_name)`. Customer facts (`customer_name`, `customer_email`, `customer_city`) depend only on `order_id`, and product facts (`category_name`, `unit_price`) depend only on `product_name`. Those are partial dependencies.
- **Migration `003_normalize_2nf.sql`:** moves each fact to the table for the thing it describes:
  - `public.customers (org_id, customer_id)` — name, email, city; `UNIQUE (org_id, email)`, email must be lowercase.
  - `public.products (org_id, product_id)` — name, category_name, unit_price; `UNIQUE (org_id, name)`.
  - `public.orders (org_id, order_id)` — customer_id (FK to customers), ordered_at.
  - `public.order_items (org_id, order_id, product_id)` — quantity, unit_price; FKs to orders (`ON DELETE CASCADE`) and products.
- IDs are deterministic (`cus_…`, `prd_…` from a hash of the email/product name), so the data moves cleanly.

### 3NF — no fact depends on another non-key column

- **Rule:** no non-key column depends on another non-key column; every fact is stored once in the table it describes.
- **What breaks it:** in `public.products`, `category_name` depends on the category, not on the product key. Renaming a category would mean updating many product rows and could leave them inconsistent.
- **Migration `004_normalize_3nf.sql`:** creates `public.categories (org_id, category_id, name)` with `UNIQUE (org_id, name)`, adds `products.category_id`, fills it from the old category names with the same `org_id`, makes it `NOT NULL`, adds a composite FK `(org_id, category_id) → categories (org_id, category_id)`, then drops `products.category_name`.

### The copy we keep on purpose

`order_items.unit_price` **deliberately breaks 3NF**. The price at the time of sale is a fact about the sale; the catalog price in `products.unit_price` can change later. If order lines read the current catalog price, raising the Pro Plan from 129.00 to 149.00 would rewrite last year's invoices (the demo data already shows Pro Plan at both prices). Keeping `unit_price` on `order_items` preserves what the customer actually paid. A test updates the catalog price and proves old order lines keep `129.00`.

## Tenancy and constraints in the database

Every row carries `org_id` (the signed-in user's company from Step 04), and the company is part of every key:

- Primary keys: `customers (org_id, customer_id)`, `categories (org_id, category_id)`, `products (org_id, product_id)`, `orders (org_id, order_id)`, `order_items (org_id, order_id, product_id)`.
- Unique keys include `org_id`: `(org_id, email)`, `(org_id, name)` on products and categories.
- Foreign keys include `org_id` on both sides: `(org_id, customer_id) → customers (org_id, customer_id)`, `(org_id, order_id) → orders`, `(org_id, product_id) → products`, `(org_id, category_id) → categories`. A row in one company can never point at another company's row.
- `NOT NULL` on every key and required value, `CHECK` constraints for positive quantities, non-negative prices, lowercase email and non-empty names/categories, and `UNIQUE` constraints where duplicates would be wrong.
- Deleting a customer with orders is refused by the FK, so order history stays valid. Deleting an order cascades to its order lines (`ON DELETE CASCADE`).

Migration `005_indexes.sql` adds indexes for the tenant-scoped queries.

## Migrations and seed data

- Numbered SQL files live in `db/migrations/` (`001`–`005`). `npm run migrate` (`scripts/migrate.mjs`) takes a Postgres advisory lock, creates `public.schema_migrations (name, applied_at)`, applies each file once in name order inside a transaction, and records it. Running it again reports `0 applied`.
- `npm run seed -- <your-company-org-id>` (`scripts/seed-company.mjs`) copies the demo company's rows (6 customers, 3 categories, 8 products, 23 orders, 28 order items, 31 flat rows) into your own company inside one transaction, after clearing any earlier copy for that company. It refuses `demo-company` itself. The same copy function lives in `src/seed.ts` and is used by tests.
- `npm test` (`scripts/test.mjs`) creates a **throwaway Neon database** for each run, applies the migrations to it, runs both test suites against that real Postgres database, and drops it at the end. No mocks.

## ER diagram

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : "sold as"
    CATEGORIES ||--o{ PRODUCTS : groups

    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
    }
    CATEGORIES {
        text org_id PK
        text category_id PK
        text name UK
    }
    PRODUCTS {
        text org_id PK
        text product_id PK
        text name UK
        text category_id FK
        numeric unit_price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        text customer_id FK
        date ordered_at
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK
        text product_id PK
        integer quantity
        numeric unit_price "copy on purpose: price at sale time"
    }
```

Relationships: one customer places many orders; one order contains many order items; one product is sold as many order items; one category groups many products. Every relationship is one-to-many, and every table is scoped by `org_id`. `order_items` is the junction that resolves the many-to-many between orders and products, carrying `quantity` and the deliberate `unit_price` copy.

## The three read-only tools

All three are built fresh per request, read the caller's company from the verified access token (never from tool arguments), and mark `readOnlyHint: true`. **No tool accepts SQL.** Each question name maps to fixed SQL with a `$1` parameter for `org_id`.

- **`describe_schema`** — returns the five normalized tables with column names, types, nullability, defaults, primary keys, unique constraints, foreign keys (in key order) and design notes. No sample rows, so the result stays small. Use it when the user asks how the schema is designed.
- **`answer_business_question`** — takes `question`, an enum of exactly ten names, and runs the fixed query for the signed-in company:
  1. `monthly_revenue` — revenue and units per month
  2. `top_products` — top 10 products by revenue
  3. `top_customers` — top 10 customers by revenue
  4. `revenue_by_category` — revenue per category
  5. `monthly_order_count` — distinct orders per month
  6. `average_order_value` — average revenue per order and order count
  7. `sales_by_city` — revenue per customer city
  8. `units_sold_by_product` — top 10 products by units
  9. `repeat_customers` — customers with more than one order
  10. `monthly_units_sold` — units per month
- **`compare_designs`** — takes the same `question` enum, runs it against both `staging.flat_sales` and the normalized tables for the signed-in company, and reports the two result sets, row-by-row differences, and the flat-table anomalies (customers with conflicting repeated details, multi-value cells, inconsistent product categories/prices) plus notes on update, insert and delete anomalies. With the demo data, `monthly_revenue` differs in October, November and December because the three multi-value rows are excluded from the normalized tables.

Every query is parameterized with `org_id = $1`, so another company's rows never appear. Tenant isolation is tested at both levels: the query functions and the MCP tools.

## Verification

- `npm test`: **39 tests pass** — 27 Worker/MCP tests (3 files: OAuth/auth, OAuth network, sales tools) and 12 database tests, all against a real throwaway Neon Postgres database created and dropped by the run.
- `npm run typecheck`: passes.
- Fresh branch: migrations `001`–`005` apply cleanly to the fresh Neon `step-05` branch; running `npm run migrate` again reports `0 applied, 5 already applied`.
- Live Worker probe: `POST /mcp` without a token → `401` with `WWW-Authenticate`; protected-resource metadata returns this server's `/mcp` URL; `/sign-in` → `200`; trailing `/mcp/` → `308` to `/mcp`; status page lists the three sales tools.
- Live end-to-end smoke test (temporary account, then deleted): signed up, completed OAuth with PKCE and consent, seeded the account's company, and called `describe_schema` (5 tables), `answer_business_question monthly_revenue` (12 rows), `top_products` (`Enterprise Plan`, `1996.00`) and `compare_designs` (3 differences, 3 multi-value cells) through the deployed Worker against Neon.

## Commands

```powershell
# From step-05-relational-databases
npm install
# Put NEON_DATABASE_URL (the unpooled Neon connection string) and BETTER_AUTH_SECRET
# in .dev.vars for local work; never commit .dev.vars.
npm run migrate
npm run seed -- <your-company-org-id>
npm test
npm run dev
npm run deploy
```

Secrets for the deployed Worker (run these yourself; never paste values into chat):

```powershell
npx wrangler secret put NEON_DATABASE_URL
npx wrangler secret put BETTER_AUTH_SECRET
```

## Clients and screenshots

Step 05 is not a defence step (defences are at Steps 04, 08, 10, 15, 18 and capstone 21), so there is no video here. The checklist needs two screenshots committed in this folder: `claude.png` and `chatgpt.png`, each showing the model explaining the schema and answering a business question. Both screenshots come from one compact prompt per client that asked for the schema and the monthly revenue together, and the private sidebar (account name and chat list) is cropped out.

Suggested prompts (see `client-test-guide.md` for the full list):

1. "Explain the sales database schema: the tables, their keys and how they relate."
2. "What was the monthly revenue for each month?"
3. "Which products brought in the most revenue, and which customers spent the most?"
4. "Why did the old flat spreadsheet give one customer two different cities, and what does `compare_designs` show?"
5. "Compare the flat spreadsheet and the normalized tables for monthly revenue."

Before taking screenshots, sign in with the same account you use for the other steps. After the first sign-in, run `npm run seed -- <your-company-org-id>` so your company has the demo sales data; the org id is in the `organization` table in D1 (or in the `orgId` claim of an access token).

## Submission tasks

- [x] Step 04 code copied into `step-05-relational-databases/` and renamed `learn-mcp-step-05`, with its own D1 database (`learn-mcp-step-05-auth`) and no KV binding.
- [x] Neon project `learn-mcp-step-05` with branch `step-05` and a `dev` branch; Worker and `.dev.vars` use the `step-05` branch connection string.
- [x] KV notes tools removed; Neon `pg` connection with an error listener on every Client.
- [x] Numbered migrations `001`–`005` and `npm run migrate` (idempotent, recorded in `schema_migrations`).
- [x] Demo data in `demo-company` and `npm run seed -- <orgId>` copy script.
- [x] Three read-only tools with fixed, parameterized SQL, `readOnlyHint`, and company scoping from the verified token.
- [x] Tests against a real test Postgres database (created and dropped per run), including tenant isolation, constraints and the deliberate `unit_price` copy.
- [x] Deployed to Cloudflare; live `/mcp` URL verified (401 challenge, metadata, sign-in page, tools).
- [x] `NOTES.md` starts with the live `/mcp` URL, contains the 1NF/2NF/3NF walkthrough and Mermaid ER diagram, and ends with the three reflection lines.
- [x] Screenshots `claude.png` and `chatgpt.png` captured in Claude and ChatGPT after signing in and seeding the account's company and committed in this folder, with the private sidebar cropped out.
- [x] Tags `step-05-done` and `step-05-done-v2` created and pushed after the screenshots are in.
- [x] Google Form updated: fork URL `https://github.com/M-Adil1234/learn-mcp`, last step `05`, live URL `https://learn-mcp-step-05.adil-mcp.workers.dev/mcp` (form updated and confirmed by the learner).

## Reflection

- **What I learned:** how to move business data out of KV into a relational Postgres database, normalize a flat spreadsheet step by step through 1NF, 2NF and 3NF, and keep `unit_price` on order lines as a deliberate copy so old invoices never change.
- **What was hard and how I got past it:** putting `org_id` into every primary, unique and foreign key so one company's rows can never link to another's, and replacing the notes tools with fixed, parameterized queries that never accept SQL from the model. Writing tests against a real throwaway Postgres database each run made the schema and tenancy rules provable rather than assumed.
- **What I will learn next on my own:** Hyperdrive, write tools and row-level security for production data in Step 06.
