# Step 04 - Client Test and Defence Guide

Live MCP endpoint: `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp`

The Worker is deployed and the live OAuth metadata, 401 challenge, sign-in page and JWKS already work. The remaining checklist items need your own Claude/ChatGPT accounts, your voice in a short defence video, and your Google Form update.

## 1. Test in Claude

1. Open Claude (claude.ai or Claude Desktop) and add a custom connector with this exact URL (no trailing slash):
   `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp`
2. Claude opens the server's sign-in page. Create a new account with your email and a password of at least 8 characters (or sign in if you already created one).
3. On the consent page, check it says the app wants to connect to your account notes, then choose **Allow**.
4. Ask Claude to create a personal note, for example:
   `Create a note: Called Ali at Karachi Foods, wants a price list on Friday.`
5. Ask Claude to list or read your note:
   `List my notes and show me the Karachi Foods note.`
6. Take screenshots showing **signing in/consent** and **using your own notes**. Save the main one in `step-04-auth/` as `claude.png`; add `claude-2.png`, etc. if you need more. Crop out private email addresses/keys if you do not want them public.

## 2. Test in ChatGPT

Use the deployed URL, not local dev, because ChatGPT's Client ID Metadata Document fetch needs the deployed Worker.

1. In ChatGPT, open **Settings > Connectors** (or the custom MCP server / developer-mode area available to your account) and add a custom MCP server:
   `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp`
2. Complete sign-in and consent as in Claude. You can reuse the same account or create a second account to prove that each user sees only their own notes.
3. In a new chat with the connector enabled, ask it to create/list your own note, for example:
   `Create a note for Karachi Foods: Ali asked for the December price list. Then list my notes.`
4. Take screenshots showing **signing in/connecting** and **using your own notes**. Save the main one as `chatgpt.png`; add extra numbered files if useful.

If your Claude/ChatGPT build does not show the sign-in page in a capturable way, capture the connected/authorized state plus the note being used, and note what the client showed. Do not fake or edit the screenshot content; only crop private data.

## 3. Record the milestone project defence

Step 04 is milestone 1, so a defence is required. Record a **screen recording up to 5 minutes with your voice** and upload it where the grader can open it without signing in (for example unlisted YouTube, Loom or a shared Google Drive link). Cover these four points in your own words:

1. **It works:** show the live server working in Claude or ChatGPT (under one minute): sign in, create/list/read a note.
2. **One tool end to end:** pick one tool, for example `create_note` or `list_notes`, and follow it from its input schema in `src/index.ts` through `requireMcpAuth` in `src/index.ts` / `src/auth.ts` (token -> `userId`/`orgId` -> D1 `member` role) to its KV key (`noteKey`/`notePrefix`) and back to what the model sees.
3. **One tenant-isolation decision:** explain why note keys are `org:<orgId>:user:<userId>:note:<noteId>` and how `get_note`, `delete_note` and `resources/read` hide another user's note as not found.
4. **One change you made:** explain one fix or decision, for example the `"zod/v4": "zod"` Wrangler alias that fixed `ZodLazy is not a constructor`, or enabling Dynamic Client Registration as the fallback behind CIMD.

Put the public video link in `step-04-auth/NOTES.md` under `## Project defence (milestone 1)` replacing the TODO line.

## 4. Google Form

After screenshots and defence link are added, update your existing bootcamp form response with:

| Field | Value |
|---|---|
| Fork URL | `https://github.com/M-Adil1234/learn-mcp` |
| Last step completed | `04` |
| Live MCP server URL | `https://learn-mcp-step-04.adil-mcp.workers.dev/mcp` |
| Project defence link | your uploaded video link |

## 5. Send back to finish the repository record

Tell me when done with:

- the screenshot file paths you saved in `step-04-auth/`;
- the defence video link;
- which registration method Claude and ChatGPT appeared to use, if visible (CIMD vs Dynamic Client Registration);
- confirmation that the Google Form was updated.

Then I will update `NOTES.md` with the defence link and client observations, commit everything, tag `step-04-done`, push, and verify the final state. (The form update itself must be done by you in your Google account.)
