https://learn-mcp-step-02.adil-mcp.workers.dev/mcp

# Step 02 — Designing Good Tools (Notes)

## What this server is

A Cloudflare Worker named `learn-mcp-step-02` serving MCP over Streamable HTTP at `/mcp`.
It replaces step 01's demo tools with Stockroom's account-notes toolset. Notes are stored in
**Workers KV** (binding `NOTES`), so they survive between requests and between copies of the
Worker. No login yet.

| Tool | Input | Output | Annotations |
|---|---|---|---|
| `list_notes` | `limit` 1–50, optional `kind` enum, optional `company` | `{ notes, count }` + readable list | `readOnlyHint` |
| `get_note` | required `id` | `{ note }` + summary | `readOnlyHint` |
| `create_note` | required `text` 3–1000, optional `contact`, `company`, `kind` | `{ note }` with `id` and `createdAt` | writes, not destructive |
| `delete_note` | required `id` | `{ id, deleted: true }` | `destructiveHint` |

`kind` is an enum: `call`, `meeting`, `email`, `other` (defaults to `other`).

## Why it is designed this way

- **Names use the user's words.** "Notes", "call", "customer", "save", "delete" are what a
  sales rep says, and claude.ai searches tools by those words.
- **Descriptions say when to use each tool**, not just what it does, so the model can choose
  between list, get, create and delete without guessing.
- **Schemas are guardrails.** Required fields, string limits and enums stop bad calls before
  they happen; `text` is trimmed and length-checked.
- **Structured output plus text.** Every tool returns machine-readable `structuredContent`
  and a short summary the model can say out loud.
- **Annotations tell the host what is safe.** Both readers are `readOnlyHint`; `delete_note`
  is `destructiveHint`, so a host can ask before deleting.
- **Errors are recoverable.** A missing id returns `isError: true` with “Call `list_notes` to
  see the ids that exist”, not a thrown exception.
- **The bad-vs-good comparison** is in `tool-design-comparison.md`; the bad tool itself is in
  `src/tool-design-bad-example.ts` and is never registered.

## Where the data lives

Notes are keys `note:<id>` in the KV namespace `learn-mcp-step-02-notes`. KV is readable by
every copy of the Worker, so a later request answered by another instance still sees the
notes. KV is eventually consistent (up to about a minute across regions), which is fine for
notes; real business data moves to Postgres in step 5.

Because Workers only receive `env` inside `fetch`, the MCP handler is created there with the
factory closing over `env`; the factory still builds a fresh `McpServer` per request, and no
request data is kept in module scope.

## Commands

```powershell
cd step-02-tool-design
npm install          # once
npm run typecheck    # wrangler types && tsc
npm test             # 8 tests
npm run dev          # local server on http://127.0.0.1:8787
npm run deploy       # publish to Cloudflare
```

## Five test prompts

Full table with expected tools is in `tool-test-prompts.md`. Short version, worded like a
real user and never naming a tool:

1. “Save a note: I called Ali at Karachi Foods and he wants a price list by Friday.”
2. “What notes do I have for Karachi Foods?”
3. “Show me only the notes from calls, not meetings.”
4. “Read me the whole note about the December catalogue.”
5. “Delete the note saying we met Zara at Lahore Textiles — I had the wrong company.”

## What was verified

| Check | Result |
|---|---|
| `npm run typecheck` | No type errors |
| `npm test` | **8/8 pass**, including annotations, structured output, errors and browser page |
| Live `tools/list` | `list_notes`, `get_note`, `create_note`, `delete_note` with the expected annotations |
| Live `create_note` | Saved a note, returned its id and timestamp |
| Live `list_notes` (filtered by company) | Found that note, count = 1 |
| Live `get_note` | Returned the full note |
| Live `delete_note` | Deleted it |
| Live `get_note` after delete | `isError: true` with “call `list_notes`” guidance |
| Opening `/mcp` in a browser | HTTP 200 status page; `/mcp/` redirects with 308 |
| Claude client test | Prompt 1 shown calling **Save an account note** (`create_note`); KV holds note `0ae52212-a565-4eaa-85a1-4921e2bce216` with the same text, contact, company and kind |
| ChatGPT client test | Prompt 1 saved note `5553afb8-0233-4631-b6f6-fe08cf461b36` in KV; prompt 2 (“What notes do I have for Karachi Foods?”) returned the saved note |

## Screenshots

Committed in this folder as `claude.png` and `chatgpt.png` (plus two more views); all four
are the unedited screenshots from the client tests.

| File | Size · dimensions | What it shows |
|---|---|---|
| `claude.png` | 151,558 bytes · 1907 × 935 | Claude: tool search, then **Save an account note** (`create_note`) with Text, Company “Karachi Foods”, Contact “Ali”, Kind “call”; response `Saved. Note 0ae52212-…` and the finished reply |
| `claude-2.png` | 145,219 bytes · 1900 × 929 | Claude: the same call and response, with the reply still finishing |
| `chatgpt.png` | 110,123 bytes · 1907 × 978 | ChatGPT: the save prompt → green “Note saved” status and note details, then the next prompt “What notes do I have for Karachi Foods?” |
| `chatgpt-2.png` | 111,932 bytes · 1910 × 907 | ChatGPT: the saved Karachi Foods note returned for that follow-up question |

Both clients wrote a real note to KV on 17 December 2026:
`0ae52212-a565-4eaa-85a1-4921e2bce216` from Claude (06:42:53Z) and
`5553afb8-0233-4631-b6f6-fe08cf461b36` from ChatGPT (06:36:59Z). ChatGPT's UI shows the save
as a green “Note saved” status pill rather than an expanded tool-call panel; the matching KV
key confirms `create_note` ran with the prompt's text, contact, company and kind.

## Secrets

None. The KV binding is not a secret, and no keys or tokens are in this step. Future secrets
go in `.dev.vars` locally and through the Cloudflare CLI in production, never in code.

## Reflection

- What I learned: A tool's name, description and schema are the interface the model actually
  sees, so splitting one vague "notes" tool into four clear ones — with required fields,
  limits and enums — changed what the model could do before any storage code was written.
- What was hard, and how I got past it: Moving the notes out of memory was the hard part.
  Cloudflare hands the Worker its bindings only inside `fetch`, so the MCP handler had to be
  built there with `env` in reach, and the notes had to live in KV so a different copy of the
  Worker could still answer. I proved it by creating, listing, reading and deleting a note
  against the live URL.
- What I will learn next on my own: How resources and prompts differ from tools, and when a
  note should be a resource, a prompt or still a tool — which is exactly what step 03 asks.
