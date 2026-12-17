import {
	McpServer,
	ResourceNotFoundError,
	ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const SERVER_NAME = "learn-mcp-step-03";
const SERVER_VERSION = "1.0.0";
const NOTE_PREFIX = "note:";

/**
 * Notes live in Workers KV, bound as NOTES. The stateless MCP handler is created
 * once per Worker isolate so its in-process event bus can carry list-changed
 * notifications from a tool call to clients holding a `subscriptions/listen`
 * stream on the same handler. Every HTTP request still gets a fresh server
 * from the factory below, so no request data or MCP session is shared.
 */
let sharedHandler: StatelessMcpHandler | undefined;

function getHandler(env: Env): StatelessMcpHandler {
	if (!sharedHandler) {
		sharedHandler = createMcpHandler(() => buildServer(env), { route: "/mcp" });
	}
	return sharedHandler;
}

const noteKind = z
	.enum(["call", "meeting", "email", "other"])
	.describe("The kind of interaction the note records. Defaults to 'other'.");

const noteSchema = z.object({
	id: z.string().describe("The note's id, used by get_note and delete_note."),
	text: z.string().describe("What the sales rep wants to remember."),
	contact: z.string().optional().describe("The person at the customer."),
	company: z.string().optional().describe("The customer company."),
	kind: z.enum(["call", "meeting", "email", "other"]).describe("The kind of interaction."),
	createdAt: z.string().describe("When the note was saved, as an ISO-8601 timestamp."),
});

const createNoteInput = z.object({
	text: z
		.string()
		.trim()
		.min(3, "text must be at least 3 characters")
		.max(1000, "text must be 1000 characters or fewer")
		.describe(
			"What happened or what to remember about the customer, for example 'Called Ali at Karachi Foods, wants a price list on Friday'.",
		),
	contact: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.optional()
		.describe("The person you spoke to, for example 'Ali'."),
	company: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.optional()
		.describe("The customer company, for example 'Karachi Foods'."),
	kind: noteKind.optional(),
});

const listNotesInput = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.optional()
		.describe("How many notes to return, newest first. Defaults to 20, maximum 50."),
	kind: noteKind.optional().describe("Only return notes of this kind, for example only calls."),
	company: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.optional()
		.describe("Only return notes about this customer company."),
});

const getNoteInput = z.object({
	id: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.describe("The note's id, exactly as returned by create_note or list_notes."),
});

type Note = z.infer<typeof noteSchema>;
type NoteKind = z.infer<typeof noteKind>;

function noteKey(id: string): string {
	return `${NOTE_PREFIX}${id}`;
}

function noteUri(id: string): string {
	return `note://${id}`;
}

function noteResource(note: Note) {
	const kind = note.kind.charAt(0).toUpperCase() + note.kind.slice(1);
	const subject = note.company ?? note.contact;
	return {
		uri: noteUri(note.id),
		name: subject ? `${kind} note for ${subject}` : `${kind} note`,
		description: note.text,
		mimeType: "text/plain",
	};
}

async function readNote(env: Env, id: string): Promise<Note | null> {
	return env.NOTES.get<Note>(noteKey(id), "json");
}

function missingNote(id: string) {
	return {
		content: [
			{
				type: "text" as const,
				text: `I could not find a note with id "${id}". Call list_notes to see the ids that exist, then try again.`,
			},
		],
		isError: true,
	};
}

function summarise(note: Note): string {
	const who = [note.contact, note.company].filter(Boolean).join(" at ");
	const about = who ? ` about ${who}` : "";
	return `Note ${note.id} (${note.kind}${about}): ${note.text}`;
}

/**
 * Builds a fresh MCP server for one request. Notes are read and written through
 * `env.NOTES`, never through module memory, because Cloudflare may serve the
 * next call from a different copy of this Worker.
 */
function buildServer(env: Env): McpServer {
	const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

	server.registerTool(
		"list_notes",
		{
			title: "List account notes",
			description:
				"List the account notes saved for customers, newest first. Use it when the user asks to see their notes, recent calls, or what was said about a customer. Returns each note's id so get_note or delete_note can use it.",
			inputSchema: listNotesInput,
			outputSchema: z.object({
				notes: z.array(noteSchema),
				count: z.number().int().describe("How many notes this result contains."),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ limit, kind, company }) => {
			const listed = await env.NOTES.list({ prefix: NOTE_PREFIX, limit: 1000 });
			const loaded = await Promise.all(
				listed.keys.map((key) => env.NOTES.get<Note>(key.name, "json")),
			);
			let notes = loaded.filter((note): note is Note => note !== null);
			if (kind) notes = notes.filter((note) => note.kind === kind);
			if (company)
				notes = notes.filter(
					(note) => note.company?.toLowerCase() === company.toLowerCase(),
				);
			notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
			notes = notes.slice(0, limit ?? 20);

			if (notes.length === 0) {
				const filter = [kind && `kind "${kind}"`, company && `company "${company}"`]
					.filter(Boolean)
					.join(" and ");
				return {
					content: [
						{
							type: "text",
							text: filter
								? `No notes match ${filter}. Call list_notes without filters to see everything, or create_note to add one.`
								: "There are no account notes yet. Use create_note to save the first one.",
						},
					],
					structuredContent: { notes: [], count: 0 },
				};
			}

			const lines = notes.map((note, index) => `${index + 1}. ${summarise(note)}`);
			return {
				content: [
					{
						type: "text",
						text: `${notes.length} note${notes.length === 1 ? "" : "s"}, newest first:\n${lines.join("\n")}`,
					},
				],
				structuredContent: { notes, count: notes.length },
			};
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Read one account note",
			description:
				"Read one account note in full by its id. Use it when the user names a note id, or asks for the whole text of a note that list_notes showed.",
			inputSchema: getNoteInput,
			outputSchema: z.object({ note: noteSchema }),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			const note = await readNote(env, id);
			if (!note) return missingNote(id);
			return {
				content: [{ type: "text", text: summarise(note) }],
				structuredContent: { note },
			};
		},
	);

	server.registerTool(
		"create_note",
		{
			title: "Save an account note",
			description:
				"Save a new account note about a customer, for example 'called Ali at Karachi Foods, wants a price list on Friday'. Use it whenever the user wants to remember something about a customer, a call, a meeting or an email.",
			inputSchema: createNoteInput,
			outputSchema: z.object({ note: noteSchema }),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ text, contact, company, kind }) => {
			const note: Note = {
				id: crypto.randomUUID(),
				text,
				kind: (kind ?? "other") as NoteKind,
				createdAt: new Date().toISOString(),
			};
			if (contact) note.contact = contact;
			if (company) note.company = company;

			await env.NOTES.put(noteKey(note.id), JSON.stringify(note));
			getHandler(env).notify.resourcesChanged();

			return {
				content: [{ type: "text", text: `Saved. ${summarise(note)}` }],
				structuredContent: { note },
			};
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete an account note",
			description:
				"Permanently delete one account note by its id. Use it only when the user asks to remove a note and has said which one; call list_notes first if the id is unclear.",
			inputSchema: getNoteInput,
			outputSchema: z.object({
				id: z.string().describe("The id of the note that was deleted."),
				deleted: z.literal(true).describe("Always true when the delete succeeded."),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			const note = await readNote(env, id);
			if (!note) return missingNote(id);

			await env.NOTES.delete(noteKey(id));
			getHandler(env).notify.resourcesChanged();

			return {
				content: [{ type: "text", text: `Deleted note ${id}.` }],
				structuredContent: { id, deleted: true as const },
			};
		},
	);

	// Resources: every note is readable data at note://{id}. The app or user
	// chooses when to attach one; the model cannot call a resource itself.
	const notesTemplate = new ResourceTemplate("note://{id}", {
		list: async () => {
			const listed = await env.NOTES.list({ prefix: NOTE_PREFIX, limit: 1000 });
			const loaded = await Promise.all(
				listed.keys.map((key) => env.NOTES.get<Note>(key.name, "json")),
			);
			const notes = loaded
				.filter((note): note is Note => note !== null)
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
			return { resources: notes.map(noteResource) };
		},
	});

	server.registerResource(
		"note",
		notesTemplate,
		{
			title: "Account note",
			description:
				"One saved account note, including its full text, at note://{id}. Reads are side-effect free; the notes tools remain available for acting on notes.",
			mimeType: "text/plain",
		},
		async (uri, variables) => {
			const raw = variables.id;
			const id = (Array.isArray(raw) ? raw[0] : raw) ?? "";
			const note = await readNote(env, id);
			if (!note) {
				throw new ResourceNotFoundError(
					uri.href,
					`There is no note at ${uri.href}. Call list_notes to see the ids that exist.`,
				);
			}
			return {
				contents: [{ uri: uri.href, mimeType: "text/plain", text: note.text }],
			};
		},
	);

	// Prompt: a named message template a person picks, with an optional tag.
	// It returns instructions for the chat model; it does not query notes itself.
	const summarizeNotesArgs = z.object({
		tag: z
			.string()
			.trim()
			.min(1)
			.max(80)
			.optional()
			.describe(
				"Optional tag or topic to focus the summary on, for example a company name or a word like 'pricing'.",
			),
	});

	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize my notes",
			description:
				"Start a summary of the account notes. If a tag is given, the summary focuses on notes that mention it. The model reads the notes with the notes tools and can attach them as note://{id} resources.",
			argsSchema: summarizeNotesArgs,
		},
		async ({ tag }) => {
			const focus = tag
				? `Focus on notes related to "${tag}". Treat a note as related when that word or phrase appears in its text, company or contact; say so if none do.`
				: "Cover all the account notes, newest first.";
			const text = [
				"Summarize my account notes with this server's notes tools.",
				"",
				focus,
				"",
				"Use list_notes to see the notes (it can filter by kind or company) and get_note when you need one note in full. When a whole note should be attached to the chat, read its resource at note://<id> with resources/read instead of pasting it.",
				"Group what you find by company or contact, call out any next steps or promises, and end with the ids of the notes you used. If there are no matching notes, say so; do not invent any.",
			].join("\n");
			return {
				description: tag
					? `Summarize the account notes related to "${tag}"`
					: "Summarize the account notes",
				messages: [
					{
						role: "user" as const,
						content: { type: "text" as const, text },
					},
				],
			};
		},
	);

	return server;
}

/**
 * Shown when a person opens the endpoint in a browser. MCP clients never see
 * this page: they send POST (or GET with Accept: application/json), and those
 * requests go straight to the handler.
 */
const statusPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${SERVER_NAME} is live</title>
<style>
	:root { color-scheme: light; }
	body { margin: 0; padding: 40px 24px; background: #f5f8fc; color: #12263a;
		font: 16px/1.6 "Segoe UI", Arial, Helvetica, sans-serif; }
	main { max-width: 760px; margin: 0 auto; background: #fff; border: 1px solid #c9d9ec;
		border-radius: 14px; padding: 28px 32px; }
	h1 { margin: 0 0 4px; font-size: 24px; }
	.ok { display: inline-block; margin-bottom: 18px; padding: 2px 10px; border-radius: 999px;
		background: #e6f6ee; color: #0e8a5f; font-size: 14px; font-weight: 700; }
	p { margin: 0 0 14px; }
	code, pre { font-family: Consolas, "Courier New", monospace; }
	code { background: #eef4fb; padding: 1px 6px; border-radius: 5px; }
	pre { background: #0f3d73; color: #fff; padding: 12px 14px; border-radius: 10px;
		overflow-x: auto; font-size: 14px; }
	table { width: 100%; border-collapse: collapse; margin: 8px 0 18px; font-size: 15px; }
	th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e3ecf6; vertical-align: top; }
	th { color: #4a5e72; font-weight: 600; white-space: nowrap; }
	.note { color: #5a6b7e; font-size: 14px; }
</style>
</head>
<body>
<main>
	<h1>${SERVER_NAME}</h1>
	<span class="ok">server is running</span>
	<p>This address is an <strong>MCP endpoint</strong>, not a web page. AI apps such as
	Claude and ChatGPT send requests here; your browser only sends <code>GET</code>, so it
	gets this status page instead of an error.</p>
	<p>The address to paste into a client is exactly:</p>
	<pre>https://learn-mcp-step-03.adil-mcp.workers.dev/mcp</pre>
	<table>
		<tr><th>Server</th><td>${SERVER_NAME} ${SERVER_VERSION}</td></tr>
		<tr><th>Transport</th><td>Streamable HTTP (stateless, no login yet)</td></tr>
		<tr><th>Storage</th><td>Workers KV, binding <code>NOTES</code> — notes survive between requests and copies</td></tr>
		<tr><th>list_notes</th><td>lists account notes, newest first (read-only)</td></tr>
		<tr><th>get_note</th><td>reads one note by id (read-only)</td></tr>
		<tr><th>create_note</th><td>saves a note about a customer contact</td></tr>
		<tr><th>delete_note</th><td>deletes one note by id (marked destructive)</td></tr>
		<tr><th>Resources</th><td>each note at <code>note://{id}</code>, with its text; a list-changed notice goes to open subscriptions when notes are created or deleted</td></tr>
		<tr><th>Prompt</th><td><code>summarize_notes</code> — a ready-made summary request, optionally focused with a tag</td></tr>
	</table>
	<p>Tools are chosen by the model, resources are attached by the app or user, and prompts are picked by the user.</p>
	<p>Try it from a client with: <em>&ldquo;Summarize my notes about Karachi Foods.&rdquo;</em></p>
	<p class="note">If a client said it could not connect, check the URL ends in
	<code>/mcp</code> with no trailing slash. A trailing slash is redirected here
	automatically.</p>
</main>
</body>
</html>`;

function wantsHtml(request: Request): boolean {
	return (request.headers.get("accept") ?? "").includes("text/html");
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname.replace(/\/+$/, "") || "/";

		// A trailing slash is the most common copy-paste mistake: point it at /mcp.
		if (path === "/mcp" && url.pathname !== "/mcp") {
			return Response.redirect(`${url.origin}/mcp${url.search}`, 308);
		}

		// Only a browser asking for HTML gets the page. MCP clients keep the protocol.
		if (request.method === "GET" && wantsHtml(request) && (path === "/mcp" || path === "/")) {
			return new Response(statusPage, {
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
				},
			});
		}

		return getHandler(env)(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
