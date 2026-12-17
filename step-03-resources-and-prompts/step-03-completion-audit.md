# Step 03 — Completion Audit

**Audited:** 17 December 2026
**Server:** `learn-mcp-step-03` · version 1.0.0
**Live URL:** https://learn-mcp-step-03.adil-mcp.workers.dev/mcp
**Repo:** https://github.com/M-Adil1234/learn-mcp
**Step folder:** `step-03-resources-and-prompts/`
**Bootcamp file:** this folder's `README.md` was never hand-edited; it matches upstream `main` (`5e3688b`).

> **Status: IN PROGRESS.** All server, test, deployment and repository-code work is done.
> The learner must still test in Claude and ChatGPT (or the Inspector), supply the client
> screenshots, and update the Google form. The `step-03-done` tag is intentionally not created
> yet. This file will be updated to the final audit once those items are complete.

---

## 1. Verdict (current)

Step 03 is **not yet fully complete**. Every item the assistant can verify from this machine
passes; the remaining items need the learner's client accounts and Google account.

| Measure | Result |
|---|---|
| Server code and tests | Done |
| Automated tests | 12 / 12 pass |
| Type check | clean (exit 0) |
| Live endpoint | HTTP 200, tools + resources + prompt + notifications verified |
| Client tests in Claude / ChatGPT | **Pending learner** |
| Screenshots `claude.png`, `chatgpt.png` | **Pending learner** |
| Fork vs `panaversity/learn-mcp` | 0 commits behind; initial step-03 commit pushed |
| Working tree | Clean after initial commit |
| Tag `step-03-done` | **Not created yet** |
| Google form | **Pending learner** |

---

## 2. Submission checklist, item by item

Taken from `step-03-resources-and-prompts/README.md` → *Submission checklist*.

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Your fork is synced with the bootcamp repo | Done | merged upstream `5e3688b` while finishing step 02; `git ls-remote` confirms upstream tip unchanged; 0 behind |
| 2 | All code for this step is in `step-03-resources-and-prompts/` and pushed to your fork | Done | initial step-03 code/docs commit pushed to `origin/main` (see §6) |
| 3 | No secrets are committed (`.dev.vars.example` only) | Done | no `.dev.vars`, keys, tokens or credentials; KV binding only |
| 4 | The server is deployed to your own Cloudflare account and the `/mcp` URL works | Done | Worker `learn-mcp-step-03`, version `1882908a-915d-43ca-8127-fb345bfe6ce4`, live MCP and HTML checks in §3 |
| 5 | It works in claude.ai or Claude Desktop | **Pending learner** | client-test-guide.md; needs note attached as resource and `summarize_notes` run |
| 6 | It works in ChatGPT (custom MCP server), or NOTES.md records how ChatGPT shows resources and prompts today | **Pending learner** | check ChatGPT's resource/prompt UI; record what it shows; MCP Inspector acceptable where needed |
| 7 | Screenshots committed as `claude.png` and `chatgpt.png`, showing a note attached as a resource and a prompt being run in Claude and ChatGPT (or the Inspector) | **Pending learner** | add extra `claude-2.png` / `chatgpt-2.png` if needed; crop private details |
| 8 | `NOTES.md` starts with this step's live `/mcp` URL | Done | line 1 is the live URL |
| 9 | `NOTES.md` ends with three reflection lines (learned / hard-and-how / next) | Done | last three bullets present |
| 10 | Tagged `step-03-done` and pushed | **Pending** | create only after screenshots + final audit commit |
| 11 | Submitted once through the form (or earlier response updated) | **Pending learner** | https://forms.gle/u1m8F7UjDJxk3J9M6 |

### Form values (when ready to update)

| Field | Value |
|---|---|
| Fork URL | `https://github.com/M-Adil1234/learn-mcp` |
| Last step completed | `03` |
| Live MCP server URL | `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp` |

Update the existing response once — do not submit duplicate entries. Only update after the
`step-03-done` tag is pushed.

---

## 3. Live server — what was measured

### MCP requests

| Request | Result |
|---|---|
| `tools/list` | HTTP 200 · `list_notes`, `get_note`, `create_note`, `delete_note` with annotations |
| `tools/call` `create_note` | HTTP 200 · `Saved. Note c9566854-4317-4e69-b072-e8952b6f2c6f (call about Ali at Karachi Foods): ...` |
| `resources/list` | HTTP 200 · `note://c9566854-...` with name `Call note for Karachi Foods`, description equal to note text, `mimeType: "text/plain"` |
| `resources/templates/list` | HTTP 200 · `note://{id}` as `name: "note"`, `title: "Account note"`, `mimeType: "text/plain"` |
| `resources/read` saved note | HTTP 200 · `contents: [{ uri: "note://c9566854-...", mimeType: "text/plain", text: "Called Ali at Karachi Foods. He wants a price list by Friday." }]` |
| `resources/read` missing note | HTTP 200 · JSON-RPC error `-32602`: "There is no note at note://00000000-0000-4000-8000-000000000000. Call list_notes to see the ids that exist." |
| `prompts/list` | HTTP 200 · `summarize_notes`, title `Summarize my notes`, argument `tag` optional |
| `prompts/get` with `tag: "pricing"` | HTTP 200 · message contains "pricing" and instructions to use `list_notes`, `get_note`, `note://<id>` and `resources/read` |
| `prompts/get` without tag | HTTP 200 · message says "Cover all the account notes, newest first." |
| Live `subscriptions/listen` + create | HTTP 200 SSE stream acknowledged `resourcesListChanged: true`, then emitted `notifications/resources/list_changed` after a live `create_note` |

Headers used: `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method`, `Mcp-Name` for named calls,
and JSON-RPC `params._meta` with protocol version and client capabilities.

### Browser requests and remote KV

| Request | Result |
|---|---|
| `GET /mcp` with `Accept: text/html` | HTTP 200 status page contains `learn-mcp-step-03` |
| `GET /mcp/` | HTTP 308 redirect to `/mcp` (test coverage) |
| Remote KV key list | `note:c9566854-4317-4e69-b072-e8952b6f2c6f` and `note:7ee04bb6-6f8b-485b-b60f-0a61c6725f11` |
| Remote KV values | Both parse to the expected note JSON (call/email, Karachi Foods, Ali) |

### Deployment facts

| Measure | Value |
|---|---|
| Worker name | `learn-mcp-step-03` |
| Account | `muhammad786adilsurmovi@gmail.com` · Free plan |
| workers.dev subdomain | `adil-mcp` |
| KV namespace | `learn-mcp-step-03-notes` · id `dde18cbaead9421aad110ca6e93311f6` · binding `NOTES` |
| Current Version ID | `1882908a-915d-43ca-8127-fb345bfe6ce4` |
| Deployed at | `2026-12-17T07:44:53.850Z` |
| Compatibility date | `2026-12-17` |

### Local dev SSE measurement

Against `npm run dev` on `http://127.0.0.1:8787`, a `subscriptions/listen` curl using a config
file received:

```
event: message
data: {"jsonrpc":"2.0","method":"notifications/subscriptions/acknowledged","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/subscriptionId":101}}}

event: message
data: {"jsonrpc":"2.0","method":"notifications/resources/list_changed","params":{"_meta":{"io.modelcontextprotocol/subscriptionId":101}}}
```

after a `create_note` call from another request.

---

## 4. Tests and type check

| Command | Result |
|---|---|
| `npm test` | Test Files 1 passed · **Tests 12 passed (12)** |
| `npm run typecheck` | exit 0, no type errors (Wrangler types + `tsc`) |

Twelve tests: the eight step-02 tool tests (`tools/list` and annotations; `create_note`;
`list_notes`; `get_note`; `delete_note` then missing; recoverable unknown-id error; empty text
rejected; browser status page + trailing-slash redirect) plus:

1. notes listed as `note://` resources and `note://{id}` template advertised;
2. `resources/read` returns the note text and a missing id returns JSON-RPC `-32602`;
3. `summarize_notes` listed with optional `tag`, `prompts/get` message references the tools,
   `note://` and `resources/read`, and a supplied tag appears in the message;
4. a `subscriptions/listen` stream receives `notifications/resources/list_changed` when
   `create_note` writes a note (test runs both requests through `worker.fetch` with explicit
   execution contexts because the test harness isolates separate `SELF.fetch` calls).

---

## 5. Client evidence

**Pending.** Required screenshots:

| File | What it must show | Status |
|---|---|---|
| `claude.png` | Claude showing a note attached as a resource and/or `summarize_notes` being run; extra view `claude-2.png` if needed | Pending learner |
| `chatgpt.png` | ChatGPT showing a note attached as a resource and/or prompt being run; or MCP Inspector fallback | Pending learner |

Seed notes for attaching: `note://c9566854-4317-4e69-b072-e8952b6f2c6f` (Call note for Karachi
Foods) and `note://7ee04bb6-6f8b-485b-b60f-0a61c6725f11` (Email note for Karachi Foods).
`client-test-guide.md` gives the click path and MCP Inspector fallback.

---

## 6. Repository record

| Commit | Message |
|---|---|
| initial step-03 commit (see `git log`) | `step-03: notes resources, summarize_notes prompt, and list-changed notifications` |
| screenshot commit | pending |
| final audit commit | pending |

Tags currently: `step-00-done`, `step-01-done`, `step-02-done`. Fork sync at audit time:
0 commits behind `panaversity/learn-mcp` (tip `5e3688b`).

---

## 7. Work checker notes

`python skills/work-checker/scripts/check.py stepcheck step-03-resources-and-prompts --run` was
run. Flagged items and why they are expected/not failures for this build:

- **No `cloudflare.config.ts`, `wrangler.jsonc` still present, Wrangler dependency, deploy uses
  Wrangler:** the checker expects the newer `cf` 1.0 project layout. This project stays on
  Wrangler by decision (same as steps 01 and 02); installing or migrating to `cf` requires
  explicit approval and is not part of the step's working deployment checklist.
- **`cloudflare.config.ts` compatibility date / Worker name checks:** follow from the same
  `cf` layout difference; `wrangler.jsonc` sets name `learn-mcp-step-03` and compatibility date
  `2026-12-17`.
- **`--run` checks fail with WinError 2:** the checker invokes `npm` in a way that does not
  resolve on this Windows setup; commands were run directly: typecheck exit 0, 12/12 tests.
- **Missing lockfile committed / uncommitted files / no tag:** captured before the initial
  step-03 commit and before final tag; re-checked in final audit.
- **Missing `Route:`, `Hours:`, `Practice:` lines in `NOTES.md`:** these come from the general
  notes template, not the step checklist. The learner has not supplied route/hours or practice
  answers, and they must not be invented.

---

## 8. Known differences that do not fail the checklist

1. **Wrangler vs `cf` 1.0.** The step README and `AGENTS.md` prefer `cf`, but this repo's
   earlier steps use Wrangler and grade the same deployed `/mcp` URL. Rebuilding on `cf` is a
   separate approved task.
2. **Notification scope.** List-changed notifications reach clients whose `subscriptions/listen`
   stream is open on the same isolate/handler. This is explicitly allowed and explained in the
   step; it is a freshness hint and real cross-isolate delivery would need a shared bus later.
3. **`tag` meaning.** Notes have no tag field, so `summarize_notes`'s optional `tag` is treated
   as a topic keyword: the prompt message asks the model to focus on notes that mention it in
   text, company or contact, and say so if none do.
4. **Seed notes in KV.** Two live notes created during verification remain in
   `learn-mcp-step-03-notes` as evidence and attachment samples. No real data is present.

---

## 9. After this step (remaining actions)

1. Learner runs the client test in Claude and ChatGPT (or Inspector fallback), supplies
   `claude.png` and `chatgpt.png` (cropped), and notes what ChatGPT shows for resources/prompts.
2. Commit screenshots, update this audit and `NOTES.md` client-test section, commit, tag
   `step-03-done`, push branch and tag.
3. Update the Google form response with the three values in §2.
4. Only then send the final step-03 completion confirmation.
5. Next step: `step-04-auth` (Better Auth + D1), with ownership checks on tools and
   `resources/read`.
