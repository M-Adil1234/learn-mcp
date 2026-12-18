import { describe, expect, it, vi } from "vitest";
import {
	CIMD_REDIRECT_STATUSES,
	createCimdTransport,
} from "../src/oauth-network";

const CLIENT_URL = "https://claude.ai/oauth/client.json";

function fakeFetch(
	responseOrError: Response | Error | ((request: Request) => Response | Promise<Response>),
	onCall?: (request: Request, init?: RequestInit) => void,
): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(input, init);
		onCall?.(request, init);
		if (responseOrError instanceof Error) throw responseOrError;
		return typeof responseOrError === "function"
			? await responseOrError(request)
			: responseOrError;
	}) as typeof fetch;
}

describe("CIMD Worker transport (createCimdTransport)", () => {
	it("refuses every redirect status (301, 302, 303, 307, 308) and cancels its body", async () => {
		expect([...CIMD_REDIRECT_STATUSES].sort()).toEqual([301, 302, 303, 307, 308]);

		for (const status of [301, 302, 303, 307, 308]) {
			let bodyCancelled = false;
			const redirect = new Response(
				new ReadableStream({
					cancel() {
						bodyCancelled = true;
					},
				}),
				{ status, headers: { location: "https://elsewhere.example/client.json" } },
			);
			let seenRedirect: RequestInit["redirect"];
			const transport = createCimdTransport(
				fakeFetch(redirect, (request, init) => {
					seenRedirect = init?.redirect;
					expect(request.url).toBe(CLIENT_URL);
					expect(request.method).toBe("GET");
				}),
			);

			await expect(transport(CLIENT_URL)).rejects.toThrow(
				`CIMD metadata fetch refused redirect (HTTP ${status})`,
			);
			expect(seenRedirect).toBe("manual");
			expect(bodyCancelled).toBe(true);
		}
	});

	it("lets 304 Not Modified through with its validators so a cached document can be reused", async () => {
		const notModified = new Response(null, {
			status: 304,
			headers: { etag: '"client-doc-v1"', "cache-control": "max-age=300" },
		});
		let seenIfNoneMatch: string | null = null;
		let seenRedirect: RequestInit["redirect"];
		const transport = createCimdTransport(
			fakeFetch(notModified, (request, init) => {
				seenIfNoneMatch = request.headers.get("if-none-match");
				seenRedirect = init?.redirect;
			}),
		);

		const result = await transport(CLIENT_URL, {
			headers: { "if-none-match": '"client-doc-v1"' },
		});

		expect(result).toBe(notModified);
		expect(result.status).toBe(304);
		expect(result.headers.get("etag")).toBe('"client-doc-v1"');
		expect(seenIfNoneMatch).toBe('"client-doc-v1"');
		expect(seenRedirect).toBe("manual");
	});

	it("passes a 200 JSON document through unchanged", async () => {
		const document = new Response(
			JSON.stringify({
				client_id: CLIENT_URL,
				client_name: "Claude",
				redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
		const transport = createCimdTransport(fakeFetch(document));

		const result = await transport(CLIENT_URL);

		expect(result).toBe(document);
		expect(result.status).toBe(200);
		await expect(result.json()).resolves.toMatchObject({ client_name: "Claude" });
	});

	it("refuses a response whose redirect was followed or reported as opaque", async () => {
		// A fetch implementation that followed the redirect anyway.
		const followed = {
			redirected: true,
			type: "basic",
			status: 200,
			body: null,
		} as unknown as Response;
		await expect(
			createCimdTransport(fakeFetch(followed))(CLIENT_URL),
		).rejects.toThrow("followed a redirect");

		// Browsers report manual redirects as an opaque-redirect response.
		const opaque = {
			redirected: false,
			type: "opaqueredirect",
			status: 0,
			body: null,
		} as unknown as Response;
		await expect(
			createCimdTransport(fakeFetch(opaque))(CLIENT_URL),
		).rejects.toThrow("CIMD metadata fetch refused redirect (HTTP 0)");
	});

	it("requires HTTPS and GET or HEAD, and refuses private or reserved client ID hosts", async () => {
		const calls = vi.fn();
		const transport = createCimdTransport(
			fakeFetch(new Response("{}", { status: 200 }), calls),
		);

		await expect(
			transport("http://claude.ai/oauth/client.json"),
		).rejects.toThrow("HTTPS");
		await expect(transport(CLIENT_URL, { method: "POST" })).rejects.toThrow(
			"GET and HEAD",
		);
		await expect(transport(CLIENT_URL, { method: "DELETE" })).rejects.toThrow(
			"GET and HEAD",
		);
		await expect(
			transport("https://127.0.0.1/oauth/client.json"),
		).rejects.toThrow("private or reserved address");
		await expect(
			transport("https://localhost/oauth/client.json"),
		).rejects.toThrow("private or reserved address");
		expect(calls).not.toHaveBeenCalled();
	});

	it("allows HEAD requests", async () => {
		const head = new Response(null, { status: 200 });
		let seenMethod: string | undefined;
		const transport = createCimdTransport(
			fakeFetch(head, (request) => {
				seenMethod = request.method;
			}),
		);

		await expect(transport(CLIENT_URL, { method: "HEAD" })).resolves.toBe(head);
		expect(seenMethod).toBe("HEAD");
	});

	it("honors an abort signal before and during the network call", async () => {
		const calls = vi.fn();
		const transport = createCimdTransport(
			fakeFetch(new Response("{}", { status: 200 }), calls),
		);

		const alreadyAborted = new AbortController();
		alreadyAborted.abort();
		await expect(
			transport(CLIENT_URL, { signal: alreadyAborted.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(calls).not.toHaveBeenCalled();

		const controller = new AbortController();
		const pendingTransport = createCimdTransport(
			fakeFetch(
				(request) =>
					new Promise<Response>((_, reject) => {
						request.signal.addEventListener("abort", () => {
							reject(
								request.signal.reason ??
									new DOMException("The operation was aborted", "AbortError"),
							);
						});
					}),
			),
		);
		const pending = pendingTransport(CLIENT_URL, {
			signal: controller.signal,
		});
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});
});
