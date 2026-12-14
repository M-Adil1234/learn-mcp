import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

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

describe("learn-mcp-step-02 notes tools", () => {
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
		expect(await browser.text()).toContain("learn-mcp-step-02");

		const slash = await SELF.fetch("https://example.com/mcp/", { redirect: "manual" });
		expect(slash.status).toBe(308);
		expect(slash.headers.get("location")).toBe("https://example.com/mcp");
	});
});
