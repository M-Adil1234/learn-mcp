# Tool design: the bad version vs the good version

This is the step's before/after comparison. The bad tool lives in
`src/tool-design-bad-example.ts` and is never imported by the server; the good tools are the
four registered in `src/index.ts`.

## The bad version

```ts
server.registerTool(
  "notes",
  {
    description: "",
    inputSchema: z.object({ data: z.any(), action: z.string().optional() }),
  },
  async () => ({ content: [{ type: "text", text: "done" }] }),
);
```

| Problem | What it causes |
|---|---|
| Name `notes` | Says nothing about what happens. claude.ai searches tools for the user's words, so "save a note about Ali" may never surface it. |
| Empty description | The model has nothing to reason with; it guesses. It may call this for reading, saving or deleting. |
| `data: z.any()` | Accepts a number, an object or 10 KB of text; failures arrive later or never. |
| `action` as a free string | Delete, read and create all hide behind one string the model must invent. |
| Output `"done"` | The model cannot confirm what was saved, cannot show an id, and cannot tell the user what happened. |
| No annotations | The host cannot warn before a destructive call, because nothing says this tool might delete. |
| No error path | A missing note looks the same as success. |

Result: wrong calls, invented arguments, no confirmation, and a user who cannot trust the
tool.

## The good version

Four tools, each with one job, a description written in the user's words, a tight schema,
structured output, annotations and a recoverable error.

| | `list_notes` | `get_note` | `create_note` | `delete_note` |
|---|---|---|---|---|
| Name matches user words | "notes", "recent calls" | "note id" | "save", "remember", "customer" | "delete", "remove" |
| Input schema | `limit` 1–50, optional `kind` enum, optional `company` | required `id`, 1–64 chars | required `text` 3–1000, optional `contact`, `company`, `kind` enum | required `id` |
| Output | `{ notes, count }` + readable list | `{ note }` + summary | `{ note }` with id and timestamp | `{ id, deleted: true }` |
| Annotations | `readOnlyHint` | `readOnlyHint` | writes, not destructive | `destructiveHint` |
| On a bad request | explains filters and suggests the next call | names the id and says to call `list_notes` | rejects the text with the rule that failed | names the id and says to call `list_notes` |

### Why the good version is chosen correctly more often

1. **The name is the search key.** A model (and claude.ai's tool search) matches the user's
   words. "Save a note about my call with Ali" contains *note*, *call* and *save*; the good
   tools are built from exactly those words, the bad one is called `notes` with no verbs.
2. **The description is the prompt.** It tells the model *when* to use the tool, not just
   what it does, so choosing between list, get, create and delete becomes a decision the
   model can make without guessing.
3. **The schema prevents bad calls instead of reporting them.** Required fields, string
   limits and enums mean most mistakes are impossible to send. `data: z.any()` makes every
   mistake possible.
4. **One job per tool.** Granularity is chosen so each tool maps to a clear user intent.
   Combining read, write and delete behind an `action` string forces the model to invent
   arguments.
5. **The result lets the model answer.** An id, a timestamp and a structured note let it
   confirm *what* was saved and refer to it later. `"done"` gives it nothing to say.
6. **Annotations let the host protect the user.** `destructiveHint` on `delete_note` means a
   host can ask before deleting, while `readOnlyHint` lets it run the readers without
   ceremony.
7. **Errors say what to do next.** "Call `list_notes` to see the ids that exist" is
   recoverable; a thrown error or a fake success is not.
