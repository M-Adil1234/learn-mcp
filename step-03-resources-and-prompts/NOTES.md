https://learn-mcp-step-03.adil-mcp.workers.dev/mcp

# Step 03 — Resources and Prompts: The Other Two MCP Primitives (Notes)

## What this server is

`learn-mcp-step-03` is the step-02 account-notes Worker, deployed as its own Worker with its
own storage (`learn-mcp-step-03-notes`, bound as `NOTES`). It keeps the four notes tools
unchanged and adds the other two MCP primitives over the same notes, so the data is reachable
all three ways.

| Primitive | What this server offers | Who chooses it |
|---|---|---|
| Tool | `list_notes`, `get_note`, `create_note`, `delete_note` (same schemas, structured output and annotations as step 02) | the **model** decides when to call it |
| Resource | each note at `note://{id}`, via the resource template `note://{id}`; read-only text of the note | the **app or user** attaches it |
| Prompt | `summarize_notes`, with an optional `tag` argument | the **user** picks it |

Notes still live in Workers KV. The four tools are unchanged in behaviour; `create_note` and
`delete_note` now also publish a resources list-changed notification to the handler.

## Resources: `note://{id}`

- **Listing.** `resources/list` returns one resource per saved note, newest first:
  - `uri`: `note://<id>`
  - `name`: e.g. `Call note for Karachi Foods` (kind + company, or contact if no company)
  - `description`: the note text (so a person can pick the right note to attach)
  - `title`: `Account note`, `mimeType`: `text/plain`
- **Template.** `resources/templates/list` returns the template
  `{ uriTemplate: "note://{id}", name: "note", title: "Account note", mimeType: "text/plain" }`.
  The list callback enumerates every existing note, so clients can either list resources or
  fill in an id themselves.
- **Reading.** `resources/read` with `note://<id>` returns
  `contents: [{ uri, mimeType: "text/plain", text: <the note's text> }]`. Reading changes
  nothing (no view counts or other side effects); writes remain tools with annotations.
- **Missing note.** Reading an id that does not exist is a protocol error (JSON-RPC error
  `-32602`) whose message says to call `list_notes` to see the ids that exist — unlike a tool,
  a resource read cannot return `isError: true`.
- **Why a resource, not a tool.** A note is read-only data with a stable address that a person
  chooses to attach to the chat. The model cannot call a resource on its own; the host or user
  decides.

## Prompt: `summarize_notes`

- **Arguments.** One optional string, `tag` (1–80 characters after trimming). `prompts/list`
  shows `tag` with `required: false`.
- **What `prompts/get` returns.** A title/description and one `user` message. The message tells
  the model to summarize the account notes with this server's notes tools:
  - `list_notes` to see the notes (optionally filtered by kind or company),
  - `get_note` when it needs one note in full,
  - `resources/read` at `note://<id>` when a whole note should be attached to the chat,
  - and to group by company or contact, call out next steps, end with the note ids used, and
    say so instead of inventing notes when none match.
  With `tag`, the message focuses on notes that mention the tag (in their text, company or
  contact).
- **What it does not do.** The prompt handler does not query KV itself; a prompt is a message
  template the user picks, not an action. `prompts/get` only returns messages for the client to
  put in the chat.

## Tool, resource or prompt? — the whole server

| Feature | Primitive | Why | Should it move? |
|---|---|---|---|
| `list_notes` | **tool** | The model chooses to search or filter mid-answer, with parameters (`company`, `kind`, `limit`). Resources are listed/attached by the app or user; the model cannot call them. | No — keep as a tool. |
| `get_note` | **tool** | The model needs to pull one note's full text on its own when the user mentions an id or asks about a note. If it were only a resource, the model could not read it in hosts that do not expose resources. | No — the `note://{id}` resource complements it as the user-facing attach path. |
| `create_note` | **tool** | A write with a side effect; the model decides to save it. Annotations mark it as writing, not destructive. | No. |
| `delete_note` | **tool** | A destructive side effect; `destructiveHint` lets the host confirm first. | No. |
| Each note at `note://{id}` (and the `note://{id}` template) | **resource** | Read-only data at a stable URI, with no side effects; the app or user decides which note to attach to the conversation. | No. |
| `summarize_notes` | **prompt** | A ready-made request template a user picks, with one argument; it returns messages, not data or actions. | Keep for this step; if the summary procedure grows into reusable know-how loaded on demand, it belongs as a skill over MCP (step 10). |

Nothing in the server needs to move right now: the tools are the model's path, the resource is
the user's attach path, and the prompt is the user's shortcut for a repeated request.

## Why MCP prompts are rarely used today, and how skills differ

Prompts remain in the MCP spec, but few servers ship them and clients surface them
inconsistently. A prompt is a static message template the **user** has to pick (for example
from a slash menu); it only helps when a person remembers it exists, and every host has to
build its own prompt UI. That is a lot of client surface for a template.

A **skill served over MCP** (step 10) travels as data — a `skill://` resource discovered from
the server's resource list, whose short description tells the model what it covers. The
difference:

| | Prompt (`summarize_notes`) | Skill over MCP (step 10) |
|---|---|---|
| Who picks it | the **user** picks it from the client's prompt menu | the **model** decides when it needs it, from the skill's description |
| When it loads | when the user invokes it, before the turn starts | on demand during the task, read through `resources/read` when relevant |
| What it returns | messages (a filled-in template) for that turn | instructions/know-how the model reads and follows, without spending context until needed |
| Why it works better across clients | depends on each host's prompt UI and support | it is just resource data, so any client that exposes resources (or a tool route to them) can carry it |

This is why resources matter more than ever: widgets (`ui://`, step 09) and skills (`skill://`,
step 10) are both built on resources.

## List-changed notifications

`create_note` and `delete_note` call the handler's `notify.resourcesChanged()` after the KV
write or delete. That publishes a `notifications/resources/list_changed` event to every open
`subscriptions/listen` stream that opted in with `notifications: { resourcesListChanged: true }`.
`resources/list` advertises `listChanged: true` through the registered resource handlers.

**Why only clients on the same handler get it.** The stateless MCP handler is created once per
Worker isolate (lazily on the first request) and reused, so its in-process event bus connects a
client's open `subscriptions/listen` stream with later tool calls in the same isolate. Each HTTP
request still gets a fresh `McpServer` from the factory. The notification is ephemeral: a
client with no open stream, or one served by another isolate (Cloudflare can run more than one
copy of the Worker), is not reached. That is fine for this step because the notification is
only a freshness hint — clients can re-list resources at any time, and the tools,
`resources/read` and prompts all work without it. Real cross-isolate delivery would need a
shared bus (for example a Durable Object or queue) in a later step.

**Two curl commands against `npm run dev`** (Terminal 1: `cd step-03-resources-and-prompts` then
`npm run dev`):

1. In a second terminal, open a listener and leave it running:

   ```bash
   curl -N -s "http://127.0.0.1:8787/mcp" \
     -H "content-type: application/json" \
     -H "MCP-Protocol-Version: 2026-07-28" \
     -H "Mcp-Method: subscriptions/listen" \
     -H "Accept: application/json, text/event-stream" \
     -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
   ```

   It prints `notifications/subscriptions/acknowledged` with `resourcesListChanged: true`.

2. In a third terminal, create a note while the listener is open:

   ```bash
   curl -s "http://127.0.0.1:8787/mcp" \
     -H "content-type: application/json" \
     -H "MCP-Protocol-Version: 2026-07-28" \
     -H "Mcp-Method: tools/call" \
     -H "Mcp-Name: create_note" \
     -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"text":"Note created while the listener is open","company":"Karachi Foods"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
   ```

   The listener prints `notifications/resources/list_changed`. `delete_note` sends the same
   notification. (On Windows PowerShell, run these in Git Bash, or save each JSON body to a
   file and use `curl.exe --data-binary @file`.)

I ran this against local dev and saw the acknowledgement and then the list-changed event; the
same flow also worked against the live URL.

## Commands

```powershell
cd step-03-resources-and-prompts
npm install          # once
npm run typecheck    # wrangler types && tsc
npm test             # 12 tests
npm run dev          # local server on http://127.0.0.1:8787
npm run deploy       # publish to Cloudflare
```

## What was verified

| Check | Result |
|---|---|
| `npm run typecheck` | Exit 0, no type errors |
| `npm test` | **12/12 pass**: the 8 notes-tool tests from step 02 plus resources list/template/read, missing resource error, prompt list/get, and the list-changed notification over `subscriptions/listen` |
| Live `tools/list` | The same four notes tools with their annotations |
| Live `resources/list` | All four saved notes listed as `note://<id>`, e.g. `Call note for Karachi Foods` |
| Live `resources/templates/list` | `note://{id}` returned as `note` |
| Live `resources/read` | Returned the note's text as `text/plain` content |
| Live `resources/read` for a missing id | JSON-RPC error `-32602` with a message to call `list_notes` |
| Live `prompts/list` / `prompts/get` | `summarize_notes` with optional `tag`; message mentions `list_notes`, `get_note`, `note://` and `resources/read`; `tag: "pricing"` focused the message on pricing |
| Live list-changed notification | `subscriptions/listen` stream acknowledged `resourcesListChanged: true`, then printed `notifications/resources/list_changed` when a note was created |
| Opening `/mcp` in a browser | HTTP 200 status page for `learn-mcp-step-03`; `/mcp/` still redirects 308 |
| Claude client test | Attached the note as `@Call note for Karachi Foods`; a second chat used `List account notes` (Company: Karachi Foods) and summarised the notes (`claude.png`, `claude-2.png`) |
| ChatGPT client test | Opened the call note card (`Call note opened successfully`) and summarised the four Karachi Foods notes via its connector (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`) |
| Prompt run in MCP Inspector | `summarize_notes` selected with `tag: "Karachi Foods"`; returned user message shown in `inspector-prompt.png` and `inspector-prompt-result.png` |

Four notes remain in `learn-mcp-step-03-notes`:

- `c9566854-4317-4e69-b072-e8952b6f2c6f` - call note from verification, created 07:45:14Z
- `7ee04bb6-6f8b-485b-b60f-0a61c6725f11` - email note from verification, created 07:45:30Z
- `28028898-fc99-4e84-8461-2033dc4551eb` - call note saved during the client tests, created 08:03:21Z
- `08e370b3-8d20-499c-9941-acbf7959c006` - call note saved during the client tests, created 08:34:27Z

All four are about Ali at Karachi Foods and are useful as attachment samples.

## How the clients showed resources and prompts today

- **Claude** showed the note as an `@Call note for Karachi Foods` mention in the message
  (`claude.png`), and the notes summary came from the `List account notes` tool
  (`claude-2.png`). The captured Claude flow did not show the named `summarize_notes` prompt
  being picked, so the MCP Inspector screenshots below provide the prompt proof.
- **ChatGPT** showed the resource access as `Retrieving Karachi Foods Call Note`, a green
  `Call note opened successfully` confirmation and a call-note card with the note text
  (`chatgpt.png`). It listed the notes with `Listed Karachi Foods account notes`
  (`chatgpt-2.png`, `chatgpt-3.png`). In these captures ChatGPT did not show a named-prompt
  menu or a `summarize_notes` prompt control, so the prompt proof comes from the MCP Inspector.

## Screenshots

| File | What it shows |
|---|---|
| `claude.png` | Claude: note attached as a resource (`@Call note for Karachi Foods`) and connector used |
| `claude-2.png` | Claude: “Summarize my notes about Karachi Foods.” → `List account notes` with Company = Karachi Foods and the notes summary |
| `chatgpt.png` | ChatGPT: “open the connector ‘Call note for Karachi Foods’” → `Retrieving Karachi Foods Call Note`, `Call note opened successfully`, note card |
| `chatgpt-2.png` | ChatGPT: “Summarize my notes about Karachi Foods.” → `Listed Karachi Foods account notes`, 4 notes found and summary |
| `chatgpt-3.png` | ChatGPT: longer follow-up summary with key requirements and recommended next action |
| `inspector-resource.png` | MCP Inspector, Resources tab: URIs (4), Templates (1), and `resources/read` preview of `note://08e370b3-...` with its `text/plain` note text |
| `inspector-prompt.png` | MCP Inspector, Prompts tab: `summarize_notes` selected, `tag` = `Karachi Foods` |
| `inspector-prompt-result.png` | MCP Inspector: messages returned by `prompts/get` for `summarize_notes`, telling the model to use `list_notes`, `get_note` and `note://<id>` with `resources/read` |

## Secrets

None. The KV binding is not a secret, and no keys or tokens are in this step. Future secrets
go in `.dev.vars` locally and through the Cloudflare CLI in production, never in code.

## Reflection

- What I learned: Tools are only one of three MCP primitives, and who controls each one decides
  the right shape: the model calls tools for actions and lookups it chooses, the app or user
  attaches resources for read-only data at a stable URI, and a user picks a prompt for a
  ready-made message template. Putting the same notes behind all three showed how one set of
  data can be reached by the model, the app and the user respectively.
- What was hard, and how I got past it: Making the list-changed notification actually reach a
  listener was the hard part. The handler had to live for the whole isolate so that a
  `subscriptions/listen` stream and the `create_note`/`delete_note` call publish on the same
  in-process event bus, while each request still gets a fresh server. Watching
  `notifications/resources/list_changed` arrive in one terminal while creating a note in
  another proved it worked.
- What I will learn next on my own: How skills over MCP carry reusable procedures as
  `skill://` resources that the model loads when needed, and how widgets (`ui://`) build on
  resources — what steps 09 and 10 are about.
