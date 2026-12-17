import {
	SELF,
	createExecutionContext,
	env,
	waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const PROTOCOL_VERSION = "2026-07-28";
const ENDPOINT = "https://example.com/mcp";

const META = {
	"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
	"io.modelcontextprotocol/clientCapabilities": {},
};

let nextId = 1;

type JsonRpcResponse = {
	jsonrpc: string;
	id: number | string;
	result?: {
		content?: Array<{ type: string; text?: string }>;
		structuredContent?: Record<string, unknown>;
		isError?: boolean;
		tools?: Array<{
			name: string;
			description?: string;
			annotations?: Record<string, boolean>;
			inputSchema?: Record<string, unknown>;
		}>;
		resources?: Array<{
			uri: string;
			name: string;
			description?: string;
			mimeType?: string;
		}>;
		resourceTemplates?: Array<{
			uriTemplate: string;
			name: string;
			description?: string;
			mimeType?: string;
		}>;
		contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
		prompts?: Array<{
			name: string;
			title?: string;
			description?: string;
			arguments?: Array<{ name: string; description?: string; required?: boolean }>;
		}>;
		messages?: Array<{
			role: string;
			content: { type: string; text?: string };
		}>;
	};
	error?: { code: number; message: string };
};

async function rpc(
	method: string,
	params: Record<string, unknown>,
): Promise<{ status: number; body: JsonRpcResponse }> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
	};
	if (typeof params.name === "string") {
		headers["Mcp-Name"] = params.name;
	}
	if (method === "resources/read" && typeof params.uri === "string") {
		headers["Mcp-Name"] = params.uri;
	}
	const response = await SELF.fetch(ENDPOINT, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: nextId++,
			method,
			params: { ...params, _meta: META },
		}),
	});
	const text = await response.text();
	let body: JsonRpcResponse;
	try {
		body = JSON.parse(text) as JsonRpcResponse;
	} catch {
		throw new Error(`Non-JSON response (${response.status}): ${text.slice(0, 400)}`);
	}
	return { status: response.status, body };
}

async function callTool(
	name: string,
	args: Record<string, unknown>,
): Promise<JsonRpcResponse["result"]> {
	const { status, body } = await rpc("tools/call", {
		name,
		arguments: args,
	});
	expect(status).toBe(200);
	return body.result;
}

async function createNote(text: string, company: string) {
	const result = await callTool("create_note", {
		text,
		company,
		contact: "Ali",
		kind: "call",
	});
	const note = result?.structuredContent?.note as {
		id: string;
		text: string;
		company?: string;
		kind: string;
		createdAt: string;
	};
	expect(note.id).toBeTruthy();
	return note;
}

describe("learn-mcp-step-03 notes server", () => {
	it("lists the four notes tools with safe annotations", async () => {
		const { status, body } = await rpc("tools/list", {});
		expect(status).toBe(200);

		const tools = body.result?.tools ?? [];
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"create_note",
			"delete_note",
			"get_note",
			"list_notes",
		]);

		const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
		expect(byName.list_notes.annotations?.readOnlyHint).toBe(true);
		expect(byName.get_note.annotations?.readOnlyHint).toBe(true);
		expect(byName.delete_note.annotations?.destructiveHint).toBe(true);
		expect(byName.create_note.annotations?.readOnlyHint).toBe(false);

		for (const tool of tools) {
			expect((tool.description ?? "").length).toBeGreaterThan(30);
		}
	});

	it("saves a note with structured output and a human summary", async () => {
		const company = `Company-${crypto.randomUUID()}`;
		const result = await callTool("create_note", {
			text: "Called Ali, wants a price list on Friday",
			contact: "Ali",
			company,
			kind: "call",
		});

		expect(result?.content?.[0]?.text).toContain("Saved.");
		const note = result?.structuredContent?.note as Record<string, unknown>;
		expect(note.text).toBe("Called Ali, wants a price list on Friday");
		expect(note.company).toBe(company);
		expect(note.kind).toBe("call");
		expect(typeof note.createdAt).toBe("string");
	});

	it("lists a saved note, newest first, with its id", async () => {
		const company = `Company-${crypto.randomUUID()}`;
		const note = await createNote("Asked for the December catalogue", company);

		const result = await callTool("list_notes", { company });
		const structured = result?.structuredContent as {
			notes: Array<{ id: string }>;
			count: number;
		};
		expect(structured.count).toBe(1);
		expect(structured.notes[0]?.id).toBe(note.id);
		expect(result?.content?.[0]?.text).toContain(note.id);
	});

	it("reads one note back by id", async () => {
		const company = `Company-${crypto.randomUUID()}`;
		const note = await createNote("Meeting moved to Monday", company);

		const result = await callTool("get_note", { id: note.id });
		const read = result?.structuredContent?.note as { id: string; text: string };
		expect(read.id).toBe(note.id);
		expect(read.text).toBe("Meeting moved to Monday");
	});

	it("deletes a note and then reports it as missing", async () => {
		const company = `Company-${crypto.randomUUID()}`;
		const note = await createNote("Old note to remove", company);

		const deleted = await callTool("delete_note", { id: note.id });
		expect(deleted?.structuredContent?.deleted).toBe(true);

		const after = await callTool("get_note", { id: note.id });
		expect(after?.isError).toBe(true);
		expect(after?.content?.[0]?.text).toContain("list_notes");
	});

	it("returns a recoverable error for an unknown id", async () => {
		const result = await callTool("get_note", { id: "does-not-exist" });
		expect(result?.isError).toBe(true);
		expect(result?.content?.[0]?.text).toMatch(/list_notes|not find/i);
	});

	it("rejects an empty note text instead of saving it", async () => {
		const { status, body } = await rpc("tools/call", {
			name: "create_note",
			arguments: { text: "" },
		});
		expect(status).toBe(200);
		expect(body.error ?? body.result?.isError).toBeTruthy();
	});

	it("keeps a browser status page and the trailing-slash redirect", async () => {
		const browser = await SELF.fetch(ENDPOINT, { headers: { accept: "text/html" } });
		expect(browser.status).toBe(200);
		expect(browser.headers.get("content-type")).toContain("text/html");
		expect(await browser.text()).toContain("learn-mcp-step-03");

		const slash = await SELF.fetch("https://example.com/mcp/", { redirect: "manual" });
		expect(slash.status).toBe(308);
		expect(slash.headers.get("location")).toBe("https://example.com/mcp");
	});

	it("lists notes as note:// resources and advertises the note://{id} template", async () => {
		const company = `Resources-${crypto.randomUUID()}`;
		const note = await createNote("Sent the revised quote to the buyer", company);

		const listed = await rpc("resources/list", {});
		expect(listed.status).toBe(200);
		const resource = listed.body.result?.resources?.find(
			(item) => item.uri === `note://${note.id}`,
		);
		expect(resource).toBeTruthy();
		expect(resource?.name).toContain(company);
		expect(resource?.description).toBe("Sent the revised quote to the buyer");
		expect(resource?.mimeType).toBe("text/plain");

		const templates = await rpc("resources/templates/list", {});
		expect(templates.status).toBe(200);
		const template = templates.body.result?.resourceTemplates?.find(
			(item) => item.uriTemplate === "note://{id}",
		);
		expect(template).toBeTruthy();
		expect(template?.name).toBe("note");
	});

	it("returns a note's text from resources/read and a protocol error when it is missing", async () => {
		const company = `Read-${crypto.randomUUID()}`;
		const note = await createNote("Price list is due on Friday", company);

		const read = await rpc("resources/read", { uri: `note://${note.id}` });
		expect(read.status).toBe(200);
		expect(read.body.result?.contents).toEqual([
			{
				uri: `note://${note.id}`,
				mimeType: "text/plain",
				text: "Price list is due on Friday",
			},
		]);

		const missing = await rpc("resources/read", {
			uri: `note://${crypto.randomUUID()}`,
		});
		expect(missing.status).toBe(200);
		expect(missing.body.result).toBeUndefined();
		expect(missing.body.error?.code).toBe(-32602);
	});

	it("offers the summarize_notes prompt with an optional tag argument", async () => {
		const listed = await rpc("prompts/list", {});
		expect(listed.status).toBe(200);
		const prompt = listed.body.result?.prompts?.find(
			(item) => item.name === "summarize_notes",
		);
		expect(prompt).toBeTruthy();
		expect(prompt?.description?.length).toBeGreaterThan(30);
		expect(prompt?.arguments).toEqual([
			expect.objectContaining({ name: "tag", required: false }),
		]);

		const plain = await rpc("prompts/get", { name: "summarize_notes" });
		expect(plain.status).toBe(200);
		expect(plain.body.result?.messages?.length).toBe(1);
		const plainText = plain.body.result?.messages?.[0]?.content.text ?? "";
		expect(plainText).toContain("list_notes");
		expect(plainText).toContain("get_note");
		expect(plainText).toContain("note://");
		expect(plainText).toContain("resources/read");

		const tagged = await rpc("prompts/get", {
			name: "summarize_notes",
			arguments: { tag: "pricing" },
		});
		expect(tagged.status).toBe(200);
		expect(tagged.body.result?.messages?.[0]?.content.text).toContain("pricing");
	});

	it(
		"notifies a subscriptions/listen stream when a note is created",
		async () => {
			// Both requests go through the Worker's own fetch in this test: the
			// Workers test harness gives SELF.fetch a separate I/O context per
			// call, and a live subscriptions/listen stream is written to from
			// another request in the same isolate, which that harness blocks.
			const controller = new AbortController();
			const listenCtx = createExecutionContext();
			const listen = await worker.fetch(
				new Request(ENDPOINT, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
						"MCP-Protocol-Version": PROTOCOL_VERSION,
						"Mcp-Method": "subscriptions/listen",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 9001,
						method: "subscriptions/listen",
						params: {
							notifications: { resourcesListChanged: true },
							_meta: META,
						},
					}),
					signal: controller.signal,
				}),
				env,
				listenCtx,
			);
			expect(listen.status).toBe(200);
			expect(listen.headers.get("content-type")).toContain("text/event-stream");

			const reader = listen.body?.getReader();
			expect(reader).toBeTruthy();
			const decoder = new TextDecoder();
			let seen = "";
			const readUntil = async (needle: string) => {
				const deadline = Date.now() + 5000;
				while (!seen.includes(needle)) {
					if (Date.now() > deadline) {
						throw new Error(`Timed out waiting for ${needle}. Saw: ${seen}`);
					}
					const chunk = await Promise.race([
						reader!.read(),
						new Promise<never>((_, reject) =>
							setTimeout(() => reject(new Error("read timed out")), 5000),
						),
					]);
					if (chunk.done) break;
					seen += decoder.decode(chunk.value, { stream: true });
				}
				return seen;
			};

			try {
				await readUntil("subscriptions/acknowledged");
				expect(seen).toContain("resourcesListChanged");

				const createCtx = createExecutionContext();
				const created = await worker.fetch(
					new Request(ENDPOINT, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"MCP-Protocol-Version": PROTOCOL_VERSION,
							"Mcp-Method": "tools/call",
							"Mcp-Name": "create_note",
						},
						body: JSON.stringify({
							jsonrpc: "2.0",
							id: 9002,
							method: "tools/call",
							params: {
								name: "create_note",
								arguments: {
									text: "Watch this note arrive on the stream",
									company: `Notify-${crypto.randomUUID()}`,
								},
								_meta: META,
							},
						}),
					}),
					env,
					createCtx,
				);
				expect(created.status).toBe(200);
				expect(await created.text()).toContain("Saved.");
				await waitOnExecutionContext(createCtx);

				await readUntil("notifications/resources/list_changed");
				expect(seen).toContain("notifications/resources/list_changed");
			} finally {
				controller.abort();
				await reader!.cancel().catch(() => {});
				await waitOnExecutionContext(listenCtx);
			}
		},
		15000,
	);
});
