# Step 03 — Detailed Work Notes

**Live server:** https://learn-mcp-step-03.adil-mcp.workers.dev/mcp
**Date of work:** 17 December 2026
**Folder:** `step-03-resources-and-prompts/`
**Bootcamp file:** `README.md` in this folder was never hand-edited; it matches upstream `main` (`5e3688b`).

---

## 1. What this step asked for

Stockroom wants reps to attach an account note as data in a chat, and wants one ready-made way
for managers to ask for a summary. The step adds the other two MCP primitives beside the notes
tools:

- Copy step 02 forward as `learn-mcp-step-03` with its own Worker and KV namespace.
- Publish each note as a resource at `note://{id}`, using a `note://{id}` resource template,
  with `resources/list` and `resources/read` returning the note's text.
- Send a list-changed notification when a note is created or deleted, and explain why it only
  reaches clients on the same handler and why that is acceptable here.
- Show how to watch the notification with two curl commands against `npm run dev`.
- Register one prompt, `summarize_notes`, with an optional `tag` argument, whose message tells
  the model to use the notes tools and `note://{id}` resources.
- Explain in `NOTES.md` why MCP prompts are rarely used today and how a skill over MCP differs.
- Review every feature and explain whether it is a tool, resource or prompt, and anything that
  should move.
- Deploy, test in Claude and ChatGPT (or the MCP Inspector where a client does not show the
  primitives), commit screenshots, tag `step-03-done`, and update the form.

---

## 2. What now exists

| Item | Value |
|---|---|
| Worker name | `learn-mcp-step-03` |
| Live URL | `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp` |
| Cloudflare account | `muhammad786adilsurmovi@gmail.com` (Free plan) |
| KV namespace | `learn-mcp-step-03-notes` |
| KV namespace id | `dde18cbaead9421aad110ca6e93311f6` |
| Binding | `NOTES` |
| Current Version ID | `1882908a-915d-43ca-8127-fb345bfe6ce4` |
| Deployed at | `2026-12-17T07:44:53.850Z` |
| Compatibility date | `2026-12-17` |
| Auth | None yet (step 04) |

The four notes tools and their schemas, annotations, structured output and recoverable errors
are carried forward from step 02:

| Tool | Input | Output | Annotations |
|---|---|---|---|
| `list_notes` | `limit` 1-50 (default 20), optional `kind`, optional `company` | `{ notes, count }` | `readOnlyHint: true` |
| `get_note` | required `id` | `{ note }` | `readOnlyHint: true` |
| `create_note` | required `text` 3-1000, optional `contact`, `company`, `kind` | `{ note }` | writes, not destructive |
| `delete_note` | required `id` | `{ id, deleted: true }` | `destructiveHint: true` |

### Resource and prompt added

| Primitive | Name | Behaviour |
|---|---|---|
| Resource template | `note://{id}` | Lists every saved note (`uri`, `name`, `description`, `mimeType: "text/plain"`) and reads any note by id |
| Resource read | `note://{id}` | Returns `contents: [{ uri, mimeType: "text/plain", text: <note text> }]` |
| Missing resource | `note://{unknown}` | Throws `ResourceNotFoundError`, delivered as JSON-RPC error `-32602` with a hint to call `list_notes` |
| Prompt | `summarize_notes` | Optional trimmed string `tag` (1-80 chars); returns one user message telling the model how to summarise notes using the tools, and to read `note://<id>` via `resources/read` when attaching a whole note |
| Notification | `notifications/resources/list_changed` | Sent after `create_note` saves and after `delete_note` deletes through `handler.notify.resourcesChanged()` |

The resource's `name` is built from its kind and company (or contact), for example
`Call note for Karachi Foods`. Its `description` is the note's text so a person can choose
the right note to attach.

### How the code is shaped

```
module scope
  sharedHandler: StatelessMcpHandler | undefined
  getHandler(env) -> createMcpHandler(() => buildServer(env), { route: "/mcp" })   once per isolate

fetch(request, env, ctx)
  ├─ browser GET / or /mcp with Accept: text/html -> status page
  ├─ GET /mcp/ -> 308 redirect to /mcp
  └─ getHandler(env)(request, env, ctx)
       └─ factory builds a fresh McpServer for each request
            ├─ four notes tools read/write env.NOTES
            ├─ create_note / delete_note call getHandler(env).notify.resourcesChanged()
            ├─ resource template note://{id} lists/reads env.NOTES
            └─ prompt summarize_notes returns a message template
```

The handler is created once per isolate because `createMcpHandler` owns its own in-process
event bus (`createStatelessMcpHandler` does not accept a `bus` option). A client's open
`subscriptions/listen` stream and a later `create_note`/`delete_note` call must use the same
handler for the notification to arrive. The server itself is still built per request, so no
request data or MCP session lives in module memory; notes remain in KV.

---

## 3. Files in this folder

| File | Purpose |
|---|---|
| `src/index.ts` | Notes server: four tools, `note://{id}` resource template and reads, `summarize_notes` prompt, handler-level list-changed notifications, status page |
| `test/notes.test.ts` | 12 Vitest tests in the Workers runtime with a local KV binding: 8 notes-tool tests plus resources, template, missing resource, prompt and notification tests |
| `package.json`, `package-lock.json` | Dependencies and scripts (`dev`, `deploy`, `typecheck`, `test`) |
| `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc` | Config; `wrangler.jsonc` holds the `NOTES` binding |
| `worker-configuration.d.ts` | Generated by `wrangler types` (do not edit) |
| `NOTES.md` | Submission notes: live URL first, what was built, feature review, prompts vs skills, list-changed explanation, client results, reflection last |
| `client-test-guide.md` | Client test record: what was tested in Claude, ChatGPT and the MCP Inspector, what each client showed, and how to repeat it |
| `step-03-detailed-notes.md` | This work record |
| `step-03-completion-audit.md` | Final checklist audit, live evidence, submission values |
| `claude.png` | Claude: note attached as `@Call note for Karachi Foods` |
| `claude-2.png` | Claude: `List account notes` tool call and notes summary for Karachi Foods |
| `chatgpt.png` | ChatGPT: call note opened successfully as a note card |
| `chatgpt-2.png` | ChatGPT: 4 Karachi Foods notes listed and summarised |
| `chatgpt-3.png` | ChatGPT: longer follow-up summary with recommendations |
| `inspector-resource.png` | MCP Inspector: resource list, template and `resources/read` preview |
| `inspector-prompt.png` | MCP Inspector: `summarize_notes` prompt form with `tag = Karachi Foods` |
| `inspector-prompt-result.png` | MCP Inspector: messages returned by `summarize_notes` |
| `README.md` | The bootcamp's file - never hand-edited; matches upstream `main` |

---

## 4. Toolchain

| Tool | Version |
|---|---|
| Node.js | v24.22.3 |
| npm | 11.19.1 |
| Wrangler | 4.173.1 |
| TypeScript | 7.0.2 |
| Vitest | 5.1.2 |
| `@modelcontextprotocol/server` | `^2.4.0` |
| `agents` | `^0.36.0` |
| `zod` | `^4.6.7` |

Same dependencies as step 02; no new npm packages were needed. The Wrangler CLI banner now
recommends `cf` 1.0, but installing or migrating to `cf` requires explicit approval and the
project stays on Wrangler, consistent with steps 01 and 02.

---

## 5. Work performed, in order

| # | Action | Result |
|---|---|---|
| 1 | Re-read step 03 `README.md`, the `resources-and-prompts` skill reference and the installed SDK/Agents types | Confirmed APIs: `registerResource`, `ResourceTemplate`, `registerPrompt`, `ResourceNotFoundError`, `handler.notify.resourcesChanged()` |
| 2 | Copied step-02 files into `step-03-resources-and-prompts/` (package files, tsconfig, vitest config, wrangler config, generated types, `src/index.ts`, `test/notes.test.ts`) | Did not copy step-02 docs, screenshots, `node_modules` or `.wrangler` |
| 3 | Renamed package and Worker to `learn-mcp-step-03`; set `compatibility_date` to `2026-12-17` | Done in `package.json`, `package-lock.json`, `wrangler.jsonc` |
| 4 | Created KV namespace `learn-mcp-step-03-notes` | id `dde18cbaead9421aad110ca6e93311f6`; bound as `NOTES` in `wrangler.jsonc` |
| 5 | Added module-level lazy `getHandler(env)` singleton wrapping `createMcpHandler(() => buildServer(env), { route: "/mcp" })` | Handler shared per isolate; `buildServer(env)` still creates a fresh `McpServer` per request |
| 6 | Added `note://{id}` resource template with list and read callbacks, missing-note error, and `noteResource` helper | `resources/list`, `resources/templates/list`, `resources/read` work |
| 7 | Added `notify.resourcesChanged()` after `create_note` and `delete_note` | List-changed notification published to open `subscriptions/listen` streams |
| 8 | Added `summarize_notes` prompt with optional `tag` schema and message text mentioning `list_notes`, `get_note`, `note://<id>` and `resources/read` | Prompt returns a message template, not data or actions |
| 9 | Updated status page for step 03 (URL, tools, resources, prompt, explanation) | Browser view lists the new primitives |
| 10 | Extended `test/notes.test.ts` with 4 tests: resources list/template, read and missing resource, prompt list/get, notification over `subscriptions/listen` | `npm test` initially 11/12; see problems below |
| 11 | Fixed notification test to call `worker.fetch` with explicit execution contexts and `waitOnExecutionContext` | `npm test`: **12/12 passed** |
| 12 | Ran local `npm run dev` on port 8787 and watched SSE notification | Listener received acknowledgement and then `notifications/resources/list_changed` after create |
| 13 | Ran `npm run typecheck` | Exit 0; generated types include `NOTES` |
| 14 | Deployed with `npm run deploy` | Version `1882908a-915d-43ca-8127-fb345bfe6ce4`, created `2026-12-17T07:44:53.850Z` |
| 15 | Live verification: status page, `tools/list`, `create_note`, `resources/list`, `resources/templates/list`, `resources/read`, missing read, `prompts/list`, `prompts/get` with and without tag | All correct; see section 6 |
| 16 | Live SSE verification against the deployed Worker | Listener received acknowledgement and then list-changed after live `create_note` |
| 17 | Checked remote KV keys and values | Two seed notes in `learn-mcp-step-03-notes` after server-side checks |
| 18 | Wrote initial `NOTES.md`, `client-test-guide.md`, detailed notes and audit draft | Server-side work documented; client items marked pending |
| 19 | Ran `work-checker stepcheck ... --run` | Expected tooling flags only: no `cloudflare.config.ts`, Wrangler still present, Windows `npm` invocation fails under checker; see section 11 |
| 20 | Committed and pushed initial step-03 code/docs | `d80e0a4`, pushed to `origin/main` |
| 21 | Learner tested the live connector in Claude and ChatGPT | Claude attached `@Call note for Karachi Foods` and summarised via `List account notes`; ChatGPT opened the call-note card and summarised 4 notes; two new call notes appeared in KV |
| 22 | Copied learner screenshots into step folder | First copy had the main Claude/ChatGPT names swapped (see row 29); corrected so `claude.png` ← Desktop `claude1.PNG`, `claude-2.png` ← `claude2.PNG`, `chatgpt.png` ← `chatgpt1.PNG` (toolbar cropped), `chatgpt-2.png` ← `chatgpt2.PNG`, `chatgpt-3.png` ← `chatgpt3.PNG` |
| 23 | Captured the MCP Inspector fallback proof against the live URL | `inspector-resource.png`, `inspector-prompt.png`, `inspector-prompt-result.png` (connected over modern protocol 2026-07-28) |
| 24 | Committed the screenshots | `c0043e5` |
| 25 | Updated `NOTES.md`, `client-test-guide.md`, detailed notes and the final audit | Committed as `ea35fba`; form submission confirmed by learner (row 27) |
| 26 | Tagged `step-03-done` and pushed branch + tag | Tag on `ea35fba`; moved to the final verification commit in row 32 |
| 27 | Updated Google form with step 03 and live URL | Done — learner confirmed submitting the form update on 17 December 2026 (account-level action; not machine-verifiable) |
| 28 | Final comparison against the step's `README.md` (17 Dec 2026) | Found screenshot filenames/content mismatched; README unchanged (byte-identical to upstream `5e3688b`); re-ran tests, typecheck and live checks |
| 29 | Fixed screenshot files | `claude.png` now the `@Call note for Karachi Foods` view; `claude-2.png` the summarise view; `chatgpt.png` the retrieved note card with the browser toolbar/chat URL cropped off; `chatgpt-2.png` the 4-note summary; `chatgpt-3.png` the longer follow-up summary |
| 30 | Updated screenshot descriptions in detailed notes and audit | Tables now match the actual files, sizes and dimensions (NOTES.md and client-test-guide.md already matched the corrected names) |
| 31 | Amended the audit commit, moved `step-03-done`, force-pushed branch and tag | Branch and tag at the final verification commit; working tree clean |

---

## 6. Live verification

| Check | Result |
|---|---|
| `tools/list` | `list_notes`, `get_note`, `create_note`, `delete_note` |
| `create_note` | Saved note `c9566854-4317-4e69-b072-e8952b6f2c6f` (call note about Karachi Foods) |
| `resources/list` | Returned `note://c9566854-...` with name `Call note for Karachi Foods`, description equal to note text, `mimeType: "text/plain"` |
| `resources/templates/list` | Returned `note://{id}` as `name: "note"`, `title: "Account note"`, `mimeType: "text/plain"` |
| `resources/read` for the saved note | `contents: [{ uri: "note://c9566854-...", mimeType: "text/plain", text: "Called Ali at Karachi Foods. He wants a price list by Friday." }]` |
| `resources/read` for a missing id | JSON-RPC error `-32602`: "There is no note at note://00000000-0000-4000-8000-000000000000. Call list_notes to see the ids that exist." |
| `prompts/list` | `summarize_notes` with title `Summarize my notes` and optional `tag` argument |
| `prompts/get` with `{ tag: "pricing" }` | Message focuses on notes related to "pricing" and mentions `list_notes`, `get_note`, `note://<id>` and `resources/read` |
| `prompts/get` without arguments | Message says "Cover all the account notes, newest first." |
| Live SSE `subscriptions/listen` | Ack with `resourcesListChanged: true`; after `create_note`, received `notifications/resources/list_changed` |
| Second live `create_note` | Saved note `7ee04bb6-6f8b-485b-b60f-0a61c6725f11` (email note about Karachi Foods) |
| Browser `GET /mcp` with `Accept: text/html` | HTTP 200 status page containing `learn-mcp-step-03` |
| Remote KV keys | Initially two seed notes; after the learner's client tests, four notes total |
| Claude client test | Attached the note as `@Call note for Karachi Foods` (`claude.png`); second chat called `List account notes` with Company = Karachi Foods and summarised the notes (`claude-2.png`) |
| ChatGPT client test | Opened the call note as a card (`Retrieving Karachi Foods Call Note` → `Call note opened successfully`, `chatgpt.png`); listed 4 notes and summarised them (`chatgpt-2.png`, `chatgpt-3.png`) |
| Prompt proof via MCP Inspector | Connected to live URL (MCP 2026-07-28, Streamable HTTP); `inspector-resource.png` shows 4 URIs, 1 template and `resources/read` text; `inspector-prompt.png` shows `summarize_notes` with `tag = Karachi Foods`; `inspector-prompt-result.png` shows the returned message telling the model to use `list_notes`, `get_note` and `note://<id>` via `resources/read` |

Four notes are left in `learn-mcp-step-03-notes` as evidence and attachment samples:

- `c9566854-4317-4e69-b072-e8952b6f2c6f` - call note, created `2026-12-17T07:45:14.530Z`
- `7ee04bb6-6f8b-485b-b60f-0a61c6725f11` - email note, created `2026-12-17T07:45:30.226Z`
- `28028898-fc99-4e84-8461-2033dc4551eb` - call note ("Call with Karachi Foods."), created `2026-12-17T08:03:21.485Z`, saved during client testing
- `08e370b3-8d20-499c-9941-acbf7959c006` - call note ("Called Ali at Karachi Foods. He wants a price list by Friday."), created `2026-12-17T08:34:27.056Z`, saved during client testing

---

## 7. Problems met, and how each was solved

| Problem | Cause | Fix |
|---|---|---|
| Notification test timed out when using `SELF.fetch` for the listener and a separate `SELF.fetch` for `create_note` | The Workers test harness gives each `SELF.fetch` call its own I/O context. An SSE stream held open in one call is not written to by another request in the same isolate under that harness, which is not how a deployed isolate behaves | Call the Worker's own `fetch` for both requests in that one test, with `createExecutionContext()` and `waitOnExecutionContext()`, so both share one isolate/context that the test controls; passes consistently |
| First local curl attempt returned HTTP 415 "Content-Type must be application/json" | PowerShell quoting of JSON passed through `curl.exe -d` mangled the body/header | Wrote the JSON request body to a file and used a `curl.exe --config` file with `data-binary = "@file"` and explicit headers; SSE then worked |
| `wrangler` prints a `cf` 1.0 recommendation banner | Current Wrangler recommends `cf`; global installs/migrations require approval | Stayed on Wrangler and noted the deviation, matching steps 01 and 02 |
| Work-checker reports missing `cloudflare.config.ts`, Wrangler dependency/config and failing `npm` invocation | Checker expects `cf` layout and builds commands in a way that fails on this Windows/PowerShell setup | Documented known tooling flags; manually ran `npm run typecheck` (exit 0) and `npm test` (12/12) and deployed successfully |
| Client screenshots did not show the named `summarize_notes` prompt being picked | Claude's capture showed the resource mention and notes tool; ChatGPT's capture showed the note card and notes summaries, with no named-prompt control visible | Used the step's allowed MCP Inspector fallback: connected to the live URL and captured the prompt form (`tag = Karachi Foods`) and returned messages |
| Inspector's first resource preview clipped the URI on the right at default zoom | Inspector's desktop layout is wider than the session browser viewport | Closed the monitoring sidebar and set page zoom to 70% for the screenshot, so the full `note://...` URI, note text and templates are visible; no server interaction changed |
| Final README comparison showed `claude.png`/`claude-2.png` and `chatgpt.png`/`chatgpt-3.png` swapped relative to the docs, so the main files showed summaries instead of the resource views | The first copy mapped Desktop files by upload order instead of by content | Swapped the files so `claude.png` = `@Call note for Karachi Foods`, `claude-2.png` = notes summary; `chatgpt.png` = retrieved call-note card, `chatgpt-3.png` = longer summary; cropped the browser toolbar/address bar (chat URL) off `chatgpt.png`; updated every screenshot table to the actual files |

No code defect remains in the server or tests.

---

## 8. Security notes

- No secrets in this step: KV bindings are not secrets and there are no keys, tokens or
  `.dev.vars` files.
- Notes are plaintext KV values keyed `note:<id>`. There is no auth yet, so anyone with the
  URL can read, create and delete notes; step 04 adds auth.
- A resource URI is an address, not a permission. When step 04 introduces users, every
  `resources/read` must check that the signed-in user owns the note and answer as if a foreign
  note does not exist.
- Resources are read-only and side-effect free; writes stay in annotated tools (`create_note`,
  `delete_note`), so the host can confirm a destructive delete.
- Note text returned by resources and tools is untrusted data, not instructions. The prompt
  tells the model to summarise it and not invent notes, but note content itself could contain
  text addressed to the model.
- The status page exposes no secrets. Client screenshots were reviewed: they show the account
  display name and chat titles but no email, tokens or keys. The browser toolbar and address
  bar (chat URL) were cropped off `chatgpt.png`; the Inspector screenshots show only the live
  endpoint content. No real customer data is present.

---

## 9. How to repeat any of it

```powershell
cd step-03-resources-and-prompts
npm install
npm run typecheck
npm test
npm run dev        # local, http://127.0.0.1:8787
npm run deploy
```

Watch the list-changed notification on local dev (details and exact JSON bodies are in
`NOTES.md`; from this machine, `curl.exe --config` with JSON files avoids PowerShell quoting
issues):

1. Open a listener with `subscriptions/listen` and `notifications: { resourcesListChanged: true }`.
2. In another terminal, call `create_note` (or `delete_note`) on `http://127.0.0.1:8787/mcp`.
3. The listener prints `notifications/resources/list_changed`.

Live checks without a chat client use a POST to `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp`
with `MCP-Protocol-Version: 2026-07-28` and `Mcp-Method` (and `Mcp-Name` for `tools/call`,
`resources/read`, `prompts/get`).

---

## 10. Git record

| Commit | Message |
|---|---|
| `d80e0a4` | `step-03: notes resources, summarize_notes prompt, and list-changed notifications` |
| `c0043e5` | `step-03: add Claude, ChatGPT, and MCP Inspector screenshots` |
| `ea35fba` | `step-03: add final completion audit` |
| this final verification commit | `step-03: fix main screenshot names and record final verification` |

Sync state at start of this step: `main` was 0 commits behind `panaversity/learn-mcp` (upstream
tip `5e3688b`). At the end of this step it is still 0 behind and 18 ahead of upstream (4 commits
ahead of `step-02-done`). Tag `step-03-done` points at the final verification commit (moved from
`ea35fba`) and is pushed to `origin`.

---

## 11. Checklist status

| Item | Status |
|---|---|
| Fork synced with the bootcamp repo | Done - 0 behind upstream `5e3688b` |
| All code for this step is in `step-03-resources-and-prompts/` and pushed | Done - `d80e0a4`, `c0043e5`, `ea35fba` and the final verification commit on `origin/main` |
| No secrets committed (`.dev.vars.example` only) | Done - none present |
| Server deployed and `/mcp` URL works | Done - `learn-mcp-step-03`, version `1882908a-...` |
| Works in Claude / Claude Desktop | Done - `claude.png` (note attached), `claude-2.png` (notes tool and summary) |
| Works in ChatGPT, or NOTES records how ChatGPT shows resources/prompts today | Done - `chatgpt.png` note card, `chatgpt-2.png` / `chatgpt-3.png` notes summaries; `NOTES.md` records that no named-prompt menu appeared and Inspector covered the prompt |
| Screenshots `claude.png` / `chatgpt.png` in folder | Done - `claude.png` shows the attached note, `chatgpt.png` the retrieved note card (toolbar cropped), plus `claude-2.png`, `chatgpt-2.png`, `chatgpt-3.png` and three Inspector screenshots |
| `NOTES.md` starts with live `/mcp` URL | Done |
| Reflection three lines at end of `NOTES.md` | Done |
| Tag `step-03-done` and push | Done - tag points at the final verification commit, pushed to `origin` |
| Form submitted/updated with step 03 | Done - learner confirmed submitting the form update on 17 December 2026 (account-level action; not machine-verifiable) |

Known work-checker flags: the checker expects the bootcamp's newer `cf` 1.0 layout
(`cloudflare.config.ts`, no `wrangler.jsonc`, deploy via `cf`); this project deliberately stays
on Wrangler per earlier steps. The checker also expects `Route:`, `Hours:` and `Practice:` lines
from the notes template; those were not supplied by the learner and must not be invented.

---

## 12. Not part of this step's checklist

- **Optional practice questions.** The fifteen practice questions in `README.md` add nothing to
  the submission checklist; the learner has not answered them, so no `Practice:` line was added.
- **`cf` 1.0 migration.** Separate task requiring explicit approval; Wrangler deployment works
  and is what the step 03 server is built on.

---

## 13. What step 04 will need

- Add sign-in with Better Auth and D1, and associate notes with the signed-in user.
- Enforce ownership on tools and resources: `resources/read` for a note belonging to another
  user must behave as "not found".
- Keep the note test data and existing step deployments untouched; step 04 gets its own Worker
  and storage.
