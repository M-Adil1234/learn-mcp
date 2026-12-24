https://learn-mcp-step-08.adil-mcp.workers.dev/mcp

# Step 08 - Semantic Search with pgvector

## What this step builds

Step 07's multi-tenant sales server with policy and product search by meaning:
pgvector tables and HNSW index on Neon, 1,024-dimension `bge-m3` embeddings
through the Workers AI `AI` binding, cited-or-abstaining policy search, product
meaning search, admin-only policy document upload, a 12-question retrieval eval
with CI, and live testing in Claude and ChatGPT for two companies. Step 08 has
its own Worker and Cloudflare resources, so Steps 01-07 keep running unchanged.

| Part | Where it lives |
|---|---|
| Worker | `learn-mcp-step-08` (secrets `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`; no Neon connection strings in the deployed Worker) |
| Users, sessions, companies, roles, invitations, OAuth | D1 `AUTH_DB` = `learn-mcp-step-08-auth` (`4134e82a-b76d-4c99-a368-6db86372fb87`), migrations `0001_better_auth_schema.sql` and `0002_tenants.sql` |
| Tenant registry and live companies | D1 `tenants`: `stockroom-demo` (`shared`, `HYPERDRIVE`), `stockroom-enterprise` (`enterprise`, `HYPERDRIVE_ENTERPRISE`) |
| Shared-tier business data | Neon `step-08` branch via Hyperdrive `learn-mcp-step-08-db` (`11bfe4f6d60a4526bfad7fee72805235`, binding `HYPERDRIVE`, caching disabled) |
| Enterprise-tier business data | Neon `step-08-enterprise` branch via Hyperdrive `learn-mcp-step-08-enterprise-db` (`74967016814d4943b5d090496979c35c`, binding `HYPERDRIVE_ENTERPRISE`, caching disabled) |
| Settings cache | Workers KV `CACHE` = `learn-mcp-step-08-cache` (`b7f7d7bd77864a6bbe3f9f6104fc043c`), keys `org:<orgId>:settings` |
| Embeddings | Workers AI binding `AI`, model `@cf/baai/bge-m3` (1,024 dimensions) for policy passages, product descriptions and user queries |
| Migration | `db/migrations/010_semantic_search.sql` |
| Question set and CI | `evals/retrieval.json`, `scripts/eval-retrieval.mjs`, root `.github/workflows/retrieval-eval.yml` |
| Policy corpus loader | `policies/manifest.json`, `policies/stockroom-demo/`, `policies/stockroom-enterprise/`, `scripts/embed.mjs` |
| Tests | `test/retrieval.test.ts`, updated `test/sales.test.ts`, `test/tenancy/tenancy.test.ts`, `test-db/security.test.ts`, `test-db/schema.test.ts` |

## Database, row-level security and embeddings

`010_semantic_search.sql` enables pgvector and adds:

- `public.policy_documents` (`org_id`, `document_id`, `title`, `updated_at`, `updated_by`) with primary key `(org_id, document_id)`.
- `public.policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`) with primary key `(org_id, document_id, line)`, a foreign key to `policy_documents` with `ON DELETE CASCADE`, and HNSW index `policy_passages_embedding_hnsw` using `vector_cosine_ops`.
- `products.description` (text) and `products.description_embedding vector(1024)`.

Both new tables have **forced** row-level security (`ENABLE` + `FORCE ROW LEVEL
SECURITY`) with tenant policies using `app.tenant_id`. The least-privilege
`mcp_connector` role (`NOBYPASSRLS`) has read/write grants on the new tables.
Every retrieval query also carries `org_id = $1` explicitly in its SQL, and
`runTenantTransaction` sets `app.tenant_id` with
`set_config('app.tenant_id', $orgId, true)` inside the transaction, so shared
tier rows are filtered by both the query and RLS. Enterprise tier goes through
its own Hyperdrive binding `HYPERDRIVE_ENTERPRISE` and dedicated Neon branch.
`test-db/security.test.ts` proves a connector session for one company cannot
read the other company's policy passages or products.

Embeddings come from `src/embed.ts` and `src/embeddings.ts`:

- `EMBEDDING_MODEL = "@cf/baai/bge-m3"`, with `EMBEDDING_DIMENSIONS = 1024`.
- `embedTexts` calls `env.AI.run(model, { text })` and validates that every
  vector has exactly 1,024 finite numbers and that the vector count matches the
  input count; anything else throws loudly.
- When `EMBED_DETERMINISTIC=1`, the deterministic test embedder is used instead,
  and `vitest.config.ts` sets `remoteBindings: false`, so unit tests and CI run
  with no Cloudflare login and no network.
- Passages and questions must use the **same** model: cosine similarity only
  compares directions in one model's embedding space, so a query vector from a
  different model has no meaningful relationship with stored vectors.

`scripts/embed.mjs` splits numbered policy rules with `splitPolicyRules` into
one passage per rule, embeds them, replaces each company's policy documents
transactionally, and embeds each product description. It loads both
`stockroom-demo` (shared) and `stockroom-enterprise` (enterprise): 30 policy
passages and 16 product descriptions in total (15 passages, 8 products and 3
documents per company). The enterprise company has lower discount limits (10%
new-customer discount, 5% renewal, finance director approval) than the demo
company (20% new-customer discount, 15% renewal, sales director approval).

The Workers AI token is kept in the git-ignored `.dev.vars` as
`WORKERS_AI_API_TOKEN` (plus `CLOUDFLARE_ACCOUNT_ID`), deliberately not
`CLOUDFLARE_API_TOKEN`, so `cf` does not pick it up for deploys. Only
`.dev.vars.example` is committed.

## Tools

All existing Step 07 tools, resources and prompts are preserved (15 tools total).

- `search_sales_policy` (read-only): embeds the user's question, returns up to 3
  policy passages with `document`, `line`, `content` and `similarity`, or
  `abstained: true` and a message that the company's policies do not cover the
  question when the best similarity is below `SIMILARITY_THRESHOLD = 0.6`. Its
  description tells the model to cite the document and line and to say the
  policies do not cover the question when abstaining.
- `find_products` (read-only): meaning search over the company's products using
  `need` (optional `limit`); returns products with `name`, `product_id`,
  `unit_price`, `description`, `similarity` and `keyword_match`. Its description
  tells the model to name the product and mention its code and price when
  useful. It uses hybrid ranking: an exact `product_id` token match in `need`
  ranks first, then cosine distance on `description_embedding`.
- `add_policy_document` (admin-only): takes a document id, title and numbered
  rules; splits one passage per rule, embeds them with the Worker's `AI`
  binding, and replaces any existing version of the same document for that
  company in one transaction. It returns a clear error for non-admins,
  oversized input, invalid documents or documents with no numbered rules.
  Annotations: `readOnlyHint: false`, `destructiveHint: true`,
  `idempotentHint: true`, `openWorldHint: false`.

## Retrieval eval and CI

`evals/retrieval.json` has 12 questions, six per company: five answerable
questions with an expected document and line, and one off-topic question
expecting `abstain`. `npm run eval:retrieval` reports found-in-top-three and
correct abstentions and fails below the minimums (10/10 found and 2/2
abstentions). The threshold was tuned on the real model: off-topic questions
topped out at similarity 0.5057 while answerable questions started at 0.6531,
so 0.6 sits between them.

Results with the real `@cf/baai/bge-m3` model and threshold 0.6:

- Found in top 3: **10/10** (minimum 10)
- Correct abstentions: **2/2** (minimum 2)

Results with `EMBED_DETERMINISTIC=1` (used by CI):

- Found in top 3: **10/10** (minimum 10)
- Correct abstentions: **2/2** (minimum 2)

The workflow lives at the repository root in `.github/workflows/retrieval-eval.yml`
(GitHub only reads workflow files from the root `.github/workflows/` directory).
It runs on Node 24, `npm ci` in this step's folder, then
`EMBED_DETERMINISTIC=1 npm run eval:retrieval`; any drop below either minimum
exits non-zero and fails CI. No network or Cloudflare credentials are needed.

## Indexes, EXPLAIN and cost

Measured on the shared-tier dev database (the table had 22 passages in total at
that moment; `stockroom-demo` owns 15 of them):

- **Before HNSW** (index dropped inside a rolled-back transaction): `Limit ->
  Sort -> Seq Scan on policy_passages` with `Filter: (org_id = ...)`, cost
  `1.58..1.59`; top-N heapsort executes in well under a millisecond.
- **After HNSW**: identical `Limit -> Sort -> Seq Scan` plan and cost at this
  size. The planner correctly considers the table tiny and computes every
  cosine distance exactly instead of using an approximate index. With
  `enable_seqscan = off` the tenant-filtered query picks the primary-key index
  scan, and with the tenant filter removed and `enable_seqscan = off` it uses
  `Index Scan using policy_passages_embedding_hnsw` with `Order By: (embedding
  <=> ...)`, confirming the index is valid and usable.
- **When HNSW starts to matter**: when a tenant has thousands to tens of
  thousands of passages, sorting exact distances for every search stops being
  free and an approximate nearest-neighbour index avoids scanning and sorting
  the whole tenant set, at the cost of exactness. Because retrieval is always
  tenant-filtered under forced RLS, recheck `EXPLAIN` at real scale; if the
  planner avoids the filtered HNSW path, partition per tenant or use pgvector's
  iterative index scans. At bootcamp scale, keeping the exact scan is the right
  measured choice.

Storage and Workers AI cost per 1,000 passages:

- **Storage**: one `vector(1024)` is 1,024 x 4 bytes = 4,096 bytes (4.1 MB per
  1,000 passages), about 4.3 MB with row and text overhead. HNSW stores a copy
  of each vector plus graph links, roughly another 4.5-5 MB per 1,000 passages,
  so plan on roughly **9-10 MB per 1,000 passages** including the index.
- **Workers AI cost**: `@cf/baai/bge-m3` is $0.012 per 1M input tokens (1,075
  neurons per 1M input tokens). The two-company policy corpus is 30 passages,
  2,343 characters, about 586 tokens, i.e. about 19.5 tokens per passage. 1,000
  passages is about 19,500 tokens, so about **$0.00023** (well under a cent, and
  only about 21 neurons against the 10,000 free neurons/day allowance). Query
  embeddings at about 20-30 tokens per search are negligible on top of that.

## Product-code hybrid decision

Three product-code questions were tested on `stockroom-demo` with the real
`bge-m3` model, comparing meaning-only cosine ranking with hybrid ranking:

| Question | Expected product | Meaning-only result | Hybrid result |
|---|---|---|---|
| "Can you find product prd_499e46230cef for me?" | Extra Storage 100GB | Onboarding Workshop first; target not in top 3 | Extra Storage 100GB first (keyword match) |
| "What does item prd_b1e2d8af50b0 include?" | Onboarding Workshop | Pro Plan first; target not in top 3 | Onboarding Workshop first (keyword match) |
| "How much is prd_a31ac21ab77c?" | Enterprise Plan | Enterprise Plan second | Enterprise Plan first (keyword match) |

Meaning-only found the target first for **0/3** questions (in top 3 for 1/3).
Hybrid with the exact-code boost found the target first for **3/3**. Because the
question set shows a clear benefit, `PRODUCT_SEARCH_SQL` stays hybrid: an exact
`product_id` token match lifts that product first, then cosine distance ranks
everything else. Meaning-only searches (no product code in `need`) are unchanged
because `keyword_match` is false for every row. The policy eval stays 10/10 +
2/2 after the change.

## Tests and verification

- `npm test`: **61 passed** in 6 worker/unit test files and **30 passed** in 2
  database test files (throwaway Neon databases created and dropped for the
  test run), including 6 retrieval tests covering vector validation, citation,
  abstention, cross-company isolation, enterprise database routing, product
  meaning and code search, admin upload/replacement, oversize documents, no-rule
  documents and transaction rollback.
- `npx tsc --noEmit`: passes.
- Live `/mcp` smoke test with OAuth access tokens for both companies (15 tools
  discovered):
  - `search_sales_policy` for the same new-customer discount question returns
    `discount-policy.md:1` similarity 0.7899 ("up to 20%") for `stockroom-demo`
    and `discount-policy.md:1` similarity 0.7863 ("up to 10%") for
    `stockroom-enterprise`.
  - Off-topic "pets in the office" question returns `abstained: true` with no
    passages for both companies.
  - `find_products` for "help getting a new team started with the product"
    returns Onboarding Workshop `prd_b1e2d8af50b0` first (similarity 0.8066).
  - `add_policy_document` saved a 2-rule smoke-test policy for `stockroom-demo`,
    reported 2 passages on lines 1 and 2, and `search_sales_policy` then cited
    `smoke-test-policy.md:2` similarity 0.8231; the smoke-test document was
    deleted afterwards, leaving the three official policy documents.

## Client testing and screenshots

Live accounts used for OAuth testing: `stockroom.demo@adil-mcp.dev` (company
`stockroom-demo`, shared tier) and `stockroom.enterprise@adil-mcp.dev` (company
`stockroom-enterprise`, enterprise tier). Connect the custom MCP server with
URL `https://learn-mcp-step-08.adil-mcp.workers.dev/mcp` and sign in through
the OAuth flow as the matching company user.

Prompts exercised:

- Policy question in own words: "Can I offer a new customer a discount on their
  first annual subscription?" - demo answers with the 20% rule cited to
  `discount-policy.md:1`; enterprise answers with the 10% rule cited to
  `discount-policy.md:1`.
- Uncovered question: "What is the company policy on bringing pets into the
  office?" - the server abstains and the client says the policies do not cover
  it.
- Product search by meaning: "I need help getting a new team started with the
  product - which product should I suggest?" - Onboarding Workshop
  (`prd_b1e2d8af50b0`).
- Same question asked by each company gets each company's own discount rule.

Screenshots are committed as `claude.png` and `chatgpt.png`:

- `claude.png` shows Claude citing `discount-policy.md` line 1 for the 20%
  new-customer discount and then saying the sales policies do not cover bringing
  pets into the office.
- `chatgpt.png` shows ChatGPT citing `discount-policy.md` line 1 for the 20%
  new-customer discount and then saying the company policies do not cover
  bringing pets into the office.

## Defence video

Defence video link: https://youtu.be/NucgxngsAFo

## Commands

```powershell
# From step-08-semantic-search-pgvector
npm install
npm run migrate        # both development databases (shared + enterprise)
npm run migrate:prod   # both production databases
npm run seed:prod -- <orgId> [--enterprise]
npm run embed          # policies + product descriptions through Workers AI
npm run embed:prod     # same against production connections
npm run eval:retrieval
$env:EMBED_DETERMINISTIC="1"; npm run eval:retrieval
npm test
npx tsc --noEmit
npm run deploy
```

## Submission checklist

- [x] Fork synced with the bootcamp repo.
- [x] All Step 08 code is in `step-08-semantic-search-pgvector/`.
- [x] No secrets committed: `.dev.vars.example` only, `.dev.vars` and `.cloudflare/` ignored.
- [x] Deployed to own Cloudflare account; `/mcp` URL works.
- [x] `evals/retrieval.json` runs in CI; NOTES records 10/10 found-in-top-three, 2/2 abstentions and threshold 0.6.
- [x] Tenant isolation: forced RLS on passages/embeddings; tests prove one company's search never returns another's passage.
- [x] Works in claude.ai or Claude Desktop (`claude.png`).
- [x] Works in ChatGPT custom MCP server (`chatgpt.png`).
- [x] Project defence recorded (up to five minutes) and link added to NOTES.md.
- [x] Screenshots `claude.png` and `chatgpt.png` committed showing a cited policy answer and an abstention in both clients.
- [x] NOTES.md starts with this step's live `/mcp` URL.
- [x] NOTES.md ends with three reflection lines.
- [x] Tagged `step-08-done` and pushed.
- [x] Google Form updated with the fork URL `https://github.com/M-Adil1234/learn-mcp`, last step `08`, and Step 08 live URL `https://learn-mcp-step-08.adil-mcp.workers.dev/mcp` (submitted and confirmed by the learner).

## Reflection

I learned how semantic search works end to end: splitting policies into one-rule passages, embedding passages and questions with the same model, and combining a measured similarity threshold with citations so the server answers or abstains instead of guessing.
The hardest part was wiring the new embedding and retrieval path through both tenant tiers and keeping forced RLS, the deterministic test embedder, and the retrieval eval aligned; I got past it by testing the embedder, schema, and cross-tenant isolation layer by layer and fixing each failure.
Next, I want to learn how to evaluate hybrid retrieval and pgvector index behaviour at larger scale, and how to expose these tools through richer MCP client experiences in the following steps.
