# Step 02 — five prompts to test tool selection

Worded the way a sales rep would say them, without naming any tool. Run each in a **new
chat** with the step-02 connector enabled. Note which tool the model picks and whether the
answer is right.

| # | Prompt | Expected tool | What the answer should show |
|---|---|---|---|
| 1 | “Save a note: I called Ali at Karachi Foods and he wants a price list by Friday.” | `create_note` | A saved note with an id; mentions Ali and Karachi Foods |
| 2 | “What notes do I have for Karachi Foods?” | `list_notes` (company filter) | The note from prompt 1, newest first |
| 3 | “Show me only the notes from calls, not meetings.” | `list_notes` (kind = call) | Only call notes; no meeting notes |
| 4 | “Read me the whole note about the December catalogue.” | `get_note` (after finding the id) | The full text of that one note |
| 5 | “Delete the note saying we met Zara at Lahore Textiles — I had the wrong company.” | `delete_note` | Confirmation of which note was deleted, then it is gone |

## If a tool is not picked

Tool choice comes from the name, the first words of the description, and the schema. Change
the words the model sees, not the storage code:

- **“What notes do I have?” never reaches `list_notes`** → put the user's noun first:
  “List the account notes…” is already first; add “what notes exist” to the description.
- **Saving is mistaken for listing** → strengthen `create_note`'s first words (“Save a new
  account note…”), and keep `list_notes` read-only and clearly about showing.
- **Deleting is never attempted** → the word “delete” is in the name and description; check
  the host is not blocking a `destructiveHint` tool silently. The user may need to confirm.
- **“December catalogue” can't be found** → `get_note` needs an id, so the model should call
  `list_notes` first. If it invents an id, the description should say to list first when the
  id is unknown.

## Extra checks worth doing

- Ask “What did Ali ask for last time?” → should list or read the Ali note, not guess.
- Ask “Delete note 123” (an id that does not exist) → should return the recoverable error
  telling the model to call `list_notes`.
- Ask “Save a note” with no details → should ask for the text rather than save an empty note.
