import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth, RESOURCE_URI } from "./auth";
import { consentPageResponse, signInPageResponse } from "./pages";
import { z } from "zod";
import { withNeonClient, type NeonEnv } from "./db";
import {
	BUSINESS_QUESTIONS,
	QUESTION_HELP,
	answerBusinessQuestion,
	compareDesigns,
	describeSchema,
	formatRows,
} from "./sales";

const SERVER_NAME = "learn-mcp-step-05";
const SERVER_VERSION = "1.0.0";
const LIVE_MCP_URL = "https://learn-mcp-step-05.adil-mcp.workers.dev/mcp";

/**
 * Access-token claims for the current MCP request. Identity comes from the
 * verified token only; tool arguments never provide it.
 */
type AccessTokenClaims = {
	sub?: string;
	orgId?: string;
};

/** The verified caller while one request is being served. */
type Identity = {
	userId: string;
	orgId: string;
	/** Always read fresh from the membership table, never from the token. */
	role: string;
};

type RequestStore = {
	env: Env;
	identity?: Identity;
};

/**
 * Per-request storage. A Worker isolate serves many requests at the same
 * time, so module-level "current user" variables are unsafe: another request
 * would overwrite them. AsyncLocalStorage keeps each request's environment
 * and identity separate, including through the MCP handler's async work.
 */
const requestStore = new AsyncLocalStorage<RequestStore>();

function requireStore(): RequestStore {
	const store = requestStore.getStore();
	if (!store) {
		throw new Error("No request context is active.");
	}
	return store;
}

function requireIdentity(): Identity {
	const identity = requireStore().identity;
	if (!identity) {
		throw new Error("No authenticated identity for this request.");
	}
	return identity;
}

function neonEnv(env: Env): NeonEnv {
	return env as unknown as NeonEnv;
}

function jsonRpcError(status: number, message: string): Response {
	return Response.json(
		{
			jsonrpc: "2.0",
			id: null,
			error: { code: -32000, message },
		},
		{ status },
	);
}

// The MCP handler: a fresh McpServer is built per request by the factory, so
// nothing from one caller's request can leak into the next one.
const mcpHandler = createMcpHandler(() => buildServer(), { route: "/mcp" });

/**
 * Wrap the MCP handler with Better Auth's requireMcpAuth: a missing or invalid
 * token gets the RFC 9728 challenge (401 with WWW-Authenticate). For a valid
 * token we resolve the caller's current role from D1 on every request. If the
 * token has no company, or the membership row is gone, the request is refused
 * with a clear JSON-RPC error.
 */
const authPOST = requireMcpAuth(
	auth,
	async (request, accessTokenClaims) => {
		const claims = accessTokenClaims as AccessTokenClaims;
		const userId = typeof claims?.sub === "string" ? claims.sub : undefined;
		const orgId = typeof claims?.orgId === "string" ? claims.orgId : undefined;

		if (!userId || !orgId) {
			return jsonRpcError(
				403,
				"This access token does not name a company. Reconnect the app and sign in again.",
			);
		}

		const store = requireStore();
		const membership = await store.env.AUTH_DB.prepare(
			"SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
		)
			.bind(userId, orgId)
			.first<{ role: string }>();

		if (!membership) {
			return jsonRpcError(
				403,
				"You are not a member of this company. Reconnect the app and sign in again.",
			);
		}

		return requestStore.run(
			{ ...store, identity: { userId, orgId, role: membership.role } },
			() => mcpHandler.fetch(request),
		);
	},
	{ resource: RESOURCE_URI },
);

const questionInput = z.object({
	question: z
		.enum(BUSINESS_QUESTIONS)
		.describe(
			`Which named business question to answer. One of: ${BUSINESS_QUESTIONS.join(", ")}. The server runs a fixed, reviewed, parameterized query for the chosen name; it never accepts SQL.`,
		),
});

const rowSchema = z.record(z.string(), z.unknown());

const describeSchemaOutput = z.object({
	tables: z.array(
		z.object({
			name: z.string(),
			columns: z.array(
				z.object({
					name: z.string(),
					type: z.string(),
					nullable: z.boolean(),
					default: z.string().nullable(),
				}),
			),
			primaryKey: z.array(z.string()),
			unique: z.array(z.array(z.string())),
			foreignKeys: z.array(
				z.object({
					columns: z.array(z.string()),
					references: z.string(),
				}),
			),
		}),
	),
	notes: z.array(z.string()),
});

const answerBusinessQuestionOutput = z.object({
	question: z.string(),
	rows: z.array(rowSchema),
	rowCount: z.number().int(),
});

const compareDesignsOutput = z.object({
	question: z.string(),
	flat: z.array(rowSchema),
	normalized: z.array(rowSchema),
	differences: z.array(
		z.object({
			key: z.string(),
			flat: rowSchema.nullable(),
			normalized: rowSchema.nullable(),
		}),
	),
	anomalies: z.object({
		repeatedCustomerDetails: z.array(
			z.object({ customer_email: z.string(), cities: z.array(z.string()) }),
		),
		multiValueCells: z.array(
			z.object({
				order_id: z.string(),
				product_name: z.string(),
				category_name: z.string(),
			}),
		),
		inconsistentProductDetails: z.array(
			z.object({
				product_name: z.string(),
				categories: z.array(z.string()),
				prices: z.array(z.string()),
			}),
		),
	}),
	notes: z.array(z.string()),
});

function describeSchemaText(result: Awaited<ReturnType<typeof describeSchema>>): string {
	const lines: string[] = [];
	for (const table of result.tables) {
		lines.push(`${table.name}`);
		for (const column of table.columns) {
			const nullable = column.nullable ? "NULL" : "NOT NULL";
			const fallback = column.default ? ` DEFAULT ${column.default}` : "";
			lines.push(`  - ${column.name}: ${column.type} ${nullable}${fallback}`);
		}
		lines.push(`  primary key: (${table.primaryKey.join(", ")})`);
		for (const unique of table.unique) {
			lines.push(`  unique: (${unique.join(", ")})`);
		}
		for (const foreignKey of table.foreignKeys) {
			lines.push(
				`  foreign key: (${foreignKey.columns.join(", ")}) -> ${foreignKey.references}`,
			);
		}
	}
	lines.push("", ...result.notes.map((note) => `Note: ${note}`));
	return lines.join("\n");
}

function compareDesignsText(
	result: Awaited<ReturnType<typeof compareDesigns>>,
): string {
	const lines = [
		`Question: ${result.question}`,
		"",
		`Flat spreadsheet (staging.flat_sales): ${result.flat.length} row(s)`,
		formatRows(result.flat),
		"",
		`Normalized tables (customers/categories/products/orders/order_items): ${result.normalized.length} row(s)`,
		formatRows(result.normalized),
		"",
		`Differences: ${result.differences.length}`,
	];
	for (const difference of result.differences) {
		lines.push(
			`  - ${difference.key}: flat=${JSON.stringify(difference.flat)} normalized=${JSON.stringify(difference.normalized)}`,
		);
	}
	lines.push(
		"",
		`Flat-table anomalies:`,
		`  - customers with repeated details that disagree: ${result.anomalies.repeatedCustomerDetails.length}`,
		...result.anomalies.repeatedCustomerDetails.map(
			(row) => `      ${row.customer_email}: ${row.cities.join(" / ")}`,
		),
		`  - cells holding several values: ${result.anomalies.multiValueCells.length}`,
		...result.anomalies.multiValueCells.map(
			(row) => `      ${row.order_id}: ${row.product_name} (${row.category_name})`,
		),
		`  - products with inconsistent category or price: ${result.anomalies.inconsistentProductDetails.length}`,
		...result.anomalies.inconsistentProductDetails.map(
			(row) =>
				`      ${row.product_name}: categories=${row.categories.join(" / ")} prices=${row.prices.join(" / ")}`,
		),
		"",
		...result.notes.map((note) => `Note: ${note}`),
	);
	return lines.join("\n");
}

function databaseError(error: unknown): { content: Array<{ type: "text"; text: string }>; isError: true } {
	const message = error instanceof Error ? error.message : String(error);
	return {
		content: [
			{
				type: "text",
				text: `Could not query the sales database: ${message}`,
			},
		],
		isError: true,
	};
}

/**
 * Builds a fresh MCP server for one request. Sales data is read from Neon
 * Postgres through `env.NEON_DATABASE_URL` on every call; each query is
 * scoped to the signed-in caller's company (`org_id`). No tool accepts SQL.
 */
function buildServer(): McpServer {
	const { env } = requireStore();
	const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales schema",
			description:
				"Describe the normalized sales database: its five tables, every column with type and nullability, primary keys, unique constraints and foreign keys, plus design notes. Use it when the user asks to explain the schema, the tables, the keys or how the normalized design is structured. Read-only and scoped to the caller's company data.",
			inputSchema: z.object({}),
			outputSchema: describeSchemaOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				const result = await withNeonClient(neonEnv(env), (client) =>
					describeSchema(client),
				);
				return {
					content: [{ type: "text", text: describeSchemaText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return databaseError(error);
			}
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a named business question",
			description:
				"Answer one of ten named business questions from the sales database for the signed-in user's company. Use it when the user asks about sales, for example monthly revenue, top products, best customers, revenue by category, order counts, average order value, sales by city, units sold, repeat customers or monthly units sold. Pick the matching question name; the server runs a fixed, reviewed, parameterized query. It never accepts SQL from the model. Prefer this over compare_designs when the user only wants the business answer.",
			inputSchema: questionInput,
			outputSchema: answerBusinessQuestionOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question }) => {
			try {
				const identity = requireIdentity();
				const result = await withNeonClient(neonEnv(env), (client) =>
					answerBusinessQuestion(client, identity.orgId, question),
				);
				return {
					content: [
						{
							type: "text",
							text: `${question} (${QUESTION_HELP[question]}): ${result.rowCount} row(s)\n${formatRows(result.rows)}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return databaseError(error);
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare the flat spreadsheet with the normalized schema",
			description:
				"Run the same named business question against the raw flat spreadsheet (staging.flat_sales) and the normalized 3NF tables for the signed-in user's company, then report differences and flat-table anomalies: repeated customer details, multi-value cells in one cell, and inconsistent product details. Use it when the user asks why normalization matters, what anomalies the old spreadsheet has, or to compare the old and new designs. Pick a question name; the server runs fixed, parameterized queries and never accepts SQL.",
			inputSchema: questionInput,
			outputSchema: compareDesignsOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question }) => {
			try {
				const identity = requireIdentity();
				const result = await withNeonClient(neonEnv(env), (client) =>
					compareDesigns(client, identity.orgId, question),
				);
				return {
					content: [{ type: "text", text: compareDesignsText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return databaseError(error);
			}
		},
	);

	// Admin-only: list the members of the caller's company.
	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the members of the caller's company (admins only). Each member is a user id with their role.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				members: z.array(
					z.object({
						id: z.string().describe("The member user id."),
						role: z.string().describe("The member's role, for example 'admin' or 'member'."),
					}),
				),
				count: z.number().int().describe("How many members this result contains."),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			const identity = requireIdentity();
			if (identity.role !== "admin") {
				return {
					content: [
						{
							type: "text",
							text: "403 Forbidden: only company admins can list company members. Ask an admin if you need the list.",
						},
					],
					isError: true,
				};
			}

			// The role is checked from the membership table above, and the list
			// is read from the same table, so no token or tool argument can widen
			// the caller's access.
			const listed = await env.AUTH_DB.prepare(
				"SELECT userId AS id, role FROM member WHERE organizationId = ? ORDER BY createdAt, userId",
			)
				.bind(identity.orgId)
				.all<{ id: string; role: string }>();
			const members = listed.results ?? [];

			return {
				content: [
					{
						type: "text",
						text: `Company has ${members.length} member${members.length === 1 ? "" : "s"}.`,
					},
				],
				structuredContent: { members, count: members.length },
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
	<span class="ok">server is running, sign-in required</span>
	<p>This address is an <strong>MCP endpoint</strong>, not a web page. AI apps such as
	Claude and ChatGPT send requests here; your browser only sends <code>GET</code>, so it
	gets this status page instead of an error.</p>
	<p>The address to paste into a client is exactly:</p>
	<pre>${LIVE_MCP_URL}</pre>
	<table>
		<tr><th>Server</th><td>${SERVER_NAME} ${SERVER_VERSION}</td></tr>
		<tr><th>Transport</th><td>Streamable HTTP (stateless, protected by OAuth sign-in)</td></tr>
		<tr><th>Sign-in</th><td>OAuth 2.1 via Better Auth; your first sign-in creates a personal company</td></tr>
		<tr><th>Tenancy</th><td>every sales row carries <code>org_id</code>, and every query is scoped to the signed-in user's company</td></tr>
		<tr><th>Storage</th><td>Business data in Neon Postgres (5 normalized tables + flat staging); auth data in D1, binding <code>AUTH_DB</code></td></tr>
		<tr><th>describe_schema</th><td>explains the tables, columns and keys (read-only)</td></tr>
		<tr><th>answer_business_question</th><td>answers one of ten named business questions with fixed SQL (read-only)</td></tr>
		<tr><th>compare_designs</th><td>compares the flat spreadsheet with the normalized schema and shows anomalies (read-only)</td></tr>
		<tr><th>list_company_members</th><td>admin-only: lists the members of your company</td></tr>
	</table>
	<p>Tools are chosen by the model. No tool accepts SQL; every query is fixed on the server.</p>
	<p>Try it from a client with: <em>&ldquo;Explain the sales database schema, then show me monthly revenue.&rdquo;</em></p>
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

		return requestStore.run({ env }, async () => {
			// A trailing slash is the most common copy-paste mistake: point it at /mcp.
			if (path === "/mcp" && url.pathname !== "/mcp") {
				return Response.redirect(`${url.origin}/mcp${url.search}`, 308);
			}

			// Better Auth serves the sign-in/sign-up API, OAuth endpoints, JWKS
			// and all discovery metadata.
			if (
				url.pathname === "/api/auth" ||
				url.pathname.startsWith("/api/auth/") ||
				url.pathname.startsWith("/.well-known/")
			) {
				return auth.handler(request);
			}

			if (url.pathname === "/sign-in") {
				if (request.method !== "GET" && request.method !== "HEAD") {
					return new Response("Method Not Allowed", {
						status: 405,
						headers: { allow: "GET, HEAD" },
					});
				}
				return signInPageResponse(request, url);
			}

			if (url.pathname === "/consent") {
				if (request.method !== "GET" && request.method !== "HEAD") {
					return new Response("Method Not Allowed", {
						status: 405,
						headers: { allow: "GET, HEAD" },
					});
				}
				return consentPageResponse(request, url);
			}

			// Only a browser asking for HTML gets the page. MCP clients keep the protocol.
			if (
				(request.method === "GET" || request.method === "HEAD") &&
				wantsHtml(request) &&
				(path === "/mcp" || path === "/")
			) {
				return new Response(request.method === "HEAD" ? null : statusPage, {
					headers: {
						"content-type": "text/html; charset=utf-8",
						"cache-control": "no-store",
					},
				});
			}

			return authPOST(request);
		});
	},
} satisfies ExportedHandler<Env>;
