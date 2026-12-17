# Step 03 — Client test record and how to repeat

Live endpoint: `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp`

The learner tested the server in Claude and ChatGPT on 17 December 2026, and the prompt
primitive was checked in the MCP Inspector because the captured client screens did not show a
named `summarize_notes` prompt control.

## What was tested

| Client | What happened | Screenshots |
|---|---|---|
| Claude | The note was attached as `@Call note for Karachi Foods` (connector used). In another chat, “Summarize my notes about Karachi Foods.” made Claude call `List account notes` with Company = Karachi Foods and summarise the notes. | `claude.png`, `claude-2.png` |
| ChatGPT | Asking to open the “Call note for Karachi Foods” connector showed `Retrieving Karachi Foods Call Note`, `Call note opened successfully`, and the note card. “Summarize my notes about Karachi Foods.” showed `Listed Karachi Foods account notes`, 4 notes found, and a full summary. | `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png` |
| MCP Inspector 2.19.0 | Connected to the live URL with Streamable HTTP; listed 4 resource URIs and the `note://{id}` template, previewed a note via `resources/read`, then selected `summarize_notes` with `tag = Karachi Foods` and ran `Get Prompt`. | `inspector-resource.png`, `inspector-prompt.png`, `inspector-prompt-result.png` |

### How each client showed the primitives

- **Claude** showed the resource as an `@Call note for Karachi Foods` mention and showed the
  notes summary through the `List account notes` tool call. Its captured flow did not show the
  named `summarize_notes` prompt being picked.
- **ChatGPT** showed resource retrieval as a note card (`Call note opened successfully`) and
  showed notes summaries via its connector. It did not show a named-prompt menu or
  `summarize_notes` control in these captures.
- **MCP Inspector** covered the prompt proof: the prompt form with `tag = Karachi Foods` and
  the returned messages telling the model to use `list_notes`, `get_note` and `note://<id>`
  with `resources/read`.

## Notes available for attaching

`learn-mcp-step-03-notes` held four notes at the final check:

- `note://c9566854-4317-4e69-b072-e8952b6f2c6f` — Call note for Karachi Foods
  ("Called Ali at Karachi Foods. He wants a price list by Friday.")
- `note://7ee04bb6-6f8b-485b-b60f-0a61c6725f11` — Email note for Karachi Foods
  ("Live SSE check: asked for the December price list.")
- `note://28028898-fc99-4e84-8461-2033dc4551eb` — Call note for Karachi Foods
  ("Call with Karachi Foods.")
- `note://08e370b3-8d20-499c-9941-acbf7959c006` — Call note for Karachi Foods
  ("Called Ali at Karachi Foods. He wants a price list by Friday.")

## How to repeat

### Claude

1. Open the step-03 connector settings and make sure
   `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp` is connected.
2. Type `@` and choose **Call note for Karachi Foods**, or send
   “Summarize my notes about Karachi Foods.”
3. If your Claude build shows prompts, type `/` or open the connector prompt menu and choose
   **Summarize my notes** (`summarize_notes`), optionally with tag `Karachi Foods`.

### ChatGPT

1. In the custom MCP connector / developer-mode settings, refresh or add the step-03 URL.
2. Send “Summarize my notes about Karachi Foods.” or ask it to open the
   **Call note for Karachi Foods** connector.
3. Note what it shows for resources and prompts: in this test it showed a note card for the
   resource and tool-based summaries, but no named prompt picker.

### MCP Inspector fallback

```powershell
npx --yes @modelcontextprotocol/inspector --web --transport http --server-url https://learn-mcp-step-03.adil-mcp.workers.dev/mcp --protocol-era auto
```

Open the local Inspector URL it prints:

- **Resources** tab → select an `Account note` → preview shows the URI and note text
  (`resources/read`).
- **Prompts** tab → select **Summarize my notes** → enter `Karachi Foods` in `tag` →
  **Get Prompt** → messages appear.

Screenshots are committed in this folder and listed in `NOTES.md`.
