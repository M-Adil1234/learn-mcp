# Step 03 — how to attach a resource and run the prompt in the clients

Live endpoint: `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp`
(no sign-in yet; reconnect or add the connector again if the client still shows step 02).

Two seed notes are already in `learn-mcp-step-03-notes`, both about Ali at Karachi Foods:

- `note://c9566854-4317-4e69-b072-e8952b6f2c6f` — Call note for Karachi Foods
  ("Called Ali at Karachi Foods. He wants a price list by Friday.")
- `note://7ee04bb6-6f8b-485b-b60f-0a61c6725f11` — Email note for Karachi Foods
  ("Live SSE check: asked for the December price list.")

## What the checklist needs in the screenshots

Committed in this folder:

- `claude.png` — Claude showing **a note attached as a resource** and **`summarize_notes`
  being run** (add `claude-2.png` if the two don't fit in one view).
- `chatgpt.png` — the same in ChatGPT, or the **MCP Inspector** where ChatGPT does not show
  resources or prompts yet (add `chatgpt-2.png` if needed).
- Crop out your email address or any other private detail before sending them.

## claude.ai and Claude Desktop

1. Open the connector settings for this bootcamp and make sure the step-03 URL
   `https://learn-mcp-step-03.adil-mcp.workers.dev/mcp` is connected (reconnect if needed so
   the client asks for the resource and prompt lists again).
2. **Attach a note as a resource.** In the chat, open the connector's resources / attach menu
   (or type `@` and look for the connector's resources) and attach **Call note for Karachi
   Foods** (`note://c9566854-…`). If the chat shows the attached resource, that is the
   resource half of the screenshot.
3. **Run the prompt.** Open the connector's prompt / slash menu and pick **summarize_notes**
   (title: *Summarize my notes*). Leave `tag` empty for all notes, or type `pricing` to focus
   it. Send it with a short instruction and let Claude use the notes tools. That exchange is
   the prompt half of the screenshot.
4. If Claude does not show resources or prompts yet, take the screenshot in the MCP Inspector
   instead and note what Claude showed (tools only, for example).

## ChatGPT (custom MCP server)

1. In ChatGPT's connector / developer-mode settings, add or refresh the custom MCP server
   with the same step-03 URL.
2. Look for a resources or prompts surface. Note exactly what ChatGPT shows today: some
   builds surface only tools. The checklist allows `NOTES.md` to record how ChatGPT shows
   resources and prompts today, so write down what you see.
3. If ChatGPT does show them, attach a note and run `summarize_notes` there and screenshot it.
4. If it does not, use the MCP Inspector for the resource-and-prompt screenshot and name it
   `chatgpt.png` (or `chatgpt-inspector.png` plus a `chatgpt.png` showing the connector/tool use).

## MCP Inspector fallback

In a terminal:

```powershell
npx @modelcontextprotocol/inspector
```

Open the Inspector URL it prints (usually `http://localhost:6274`), choose **Streamable HTTP**
as the transport, set the URL to
`https://learn-mcp-step-03.adil-mcp.workers.dev/mcp`, and connect.

- **Resources** tab → **List Resources** → select `note://c9566854-…` (Call note for Karachi
  Foods) → **Read Resource**. The note's text appears as `text/plain` content.
- **Prompts** tab → **List Prompts** → select `summarize_notes`, optionally enter `pricing`
  as `tag` → **Get Prompt**. The message tells the model to use the notes tools and
  `note://<id>` resources.

Send the screenshot files back and I'll commit them, update `NOTES.md`, finish the audit and
push the `step-03-done` tag (then you update the form with step 03 and this live URL).
