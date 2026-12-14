import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const SERVER_NAME = "learn-mcp-step-01";
const SERVER_VERSION = "1.0.0";

const greetInput = z.object({
	name: z
		.string()
		.min(1, "name is required")
		.max(80, "name must be 80 characters or fewer")
		.describe("The name of the person to greet, for example 'Ada'."),
});

const greetOutput = z.object({
	greeting: z.string().describe("A short, friendly greeting for that person."),
});

const timeInput = z.object({
	timezone: z
		.string()
		.min(1)
		.optional()
		.describe(
			"An IANA time zone name, for example 'Asia/Karachi' or 'Europe/London'. Defaults to 'UTC'.",
		),
});

const timeOutput = z.object({
	time: z.string().describe("The current local date and time, formatted for people."),
	timezone: z.string().describe("The IANA time zone the time was rendered in."),
});

/**
 * Builds a fresh MCP server for one request. Nothing in here is shared between
 * requests: the handler below calls this factory on every call, so two callers
 * can never see each other's data.
 */
function buildServer(): McpServer {
	const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			description:
				"Returns a short, friendly greeting for one person. Use it when the user says hello, or asks you to greet somebody by name.",
			inputSchema: greetInput,
			outputSchema: greetOutput,
		},
		async ({ name }) => {
			const greeting = `Hello, ${name.trim()}!`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Returns the current date and time in a given IANA time zone (UTC when no zone is given). Use it when the user asks what time or date it is.",
			inputSchema: timeInput,
			outputSchema: timeOutput,
		},
		async ({ timezone }) => {
			const zone = timezone?.trim() || "UTC";
			let formatted: string;
			try {
				formatted = new Intl.DateTimeFormat("en-GB", {
					timeZone: zone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(new Date());
			} catch {
				return {
					content: [
						{
							type: "text",
							text: `I don't know the time zone "${zone}". Use an IANA name such as "Asia/Karachi", "Europe/London" or "America/New_York".`,
						},
					],
					isError: true,
				};
			}
			return {
				content: [{ type: "text", text: `${formatted} (${zone})` }],
				structuredContent: { time: formatted, timezone: zone },
			};
		},
	);

	return server;
}

/**
 * Created once, at module level: it holds no request data, only the factory.
 */
const handler = createMcpHandler(buildServer, { route: "/mcp" });

/**
 * Shown when a person opens the endpoint in a browser. MCP clients never see
 * this page: they send POST (or GET with Accept: application/json), and those
 * requests go straight to the handler below.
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
	main { max-width: 720px; margin: 0 auto; background: #fff; border: 1px solid #c9d9ec;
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
	th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e3ecf6; }
	th { color: #4a5e72; font-weight: 600; }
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
	<pre>https://learn-mcp-step-01.adil-mcp.workers.dev/mcp</pre>
	<table>
		<tr><th>Server</th><td>${SERVER_NAME} ${SERVER_VERSION}</td></tr>
		<tr><th>Transport</th><td>Streamable HTTP (stateless, no login yet)</td></tr>
		<tr><th>Tool</th><td><code>greet</code> — takes <code>name</code>, returns a greeting</td></tr>
		<tr><th>Tool</th><td><code>get_time</code> — takes an optional IANA <code>timezone</code></td></tr>
	</table>
	<p>Try it from a client with: <em>&ldquo;Use the greet tool to greet Adil.&rdquo;</em></p>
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

		return handler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
