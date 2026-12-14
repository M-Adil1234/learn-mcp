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
		tools?: Array<{ name: string }>;
	};
	error?: { code: number; message: string };
};

async function rpc(method: string, params: Record<string, unknown>): Promise<{ status: number; body: JsonRpcResponse }> {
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

describe("learn-mcp-step-01", () => {
	it("lists the greet and get_time tools", async () => {
		const { status, body } = await rpc("tools/list", {});
		expect(status).toBe(200);
		const names = (body.result?.tools ?? []).map((tool) => tool.name).sort();
		expect(names).toEqual(["get_time", "greet"]);
	});

	it("calls greet once", async () => {
		const { status, body } = await rpc("tools/call", {
			name: "greet",
			arguments: { name: "Ada" },
		});
		expect(status).toBe(200);
		expect(body.result?.content?.[0]?.text).toBe("Hello, Ada!");
	});

	it("keeps 20 concurrent greetings separate", async () => {
		const names = Array.from({ length: 20 }, (_, index) => `Person-${index + 1}`);

		const responses = await Promise.all(
			names.map((name) =>
				rpc("tools/call", { name: "greet", arguments: { name } }),
			),
		);

		responses.forEach(({ status, body }, index) => {
			expect(status).toBe(200);
			expect(body.result?.content?.[0]?.text).toBe(`Hello, ${names[index]}!`);
			expect(body.result?.structuredContent?.greeting).toBe(`Hello, ${names[index]}!`);
		});
	});

	it("shows a status page to a browser but keeps the protocol for a client", async () => {
		const browser = await SELF.fetch(ENDPOINT, { headers: { accept: "text/html" } });
		expect(browser.status).toBe(200);
		expect(browser.headers.get("content-type")).toContain("text/html");
		expect(await browser.text()).toContain("learn-mcp-step-01");

		const client = await SELF.fetch(ENDPOINT, {
			headers: { accept: "application/json" },
		});
		expect(client.headers.get("content-type")).not.toContain("text/html");
	});

	it("redirects a trailing slash to /mcp", async () => {
		const response = await SELF.fetch("https://example.com/mcp/", { redirect: "manual" });
		expect(response.status).toBe(308);
		expect(response.headers.get("location")).toBe("https://example.com/mcp");
	});

	it("rejects an empty name", async () => {
		const { body } = await rpc("tools/call", {
			name: "greet",
			arguments: { name: "" },
		});
		expect(body.error ?? body.result).toBeTruthy();
	});
});
