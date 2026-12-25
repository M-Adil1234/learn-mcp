import { AsyncLocalStorage } from "node:async_hooks";
import {
	McpServer,
	ProtocolError,
	ProtocolErrorCode,
	ResourceNotFoundError,
	ResourceTemplate,
} from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { getOrgAdapter } from "better-auth/plugins/organization";
import { z } from "zod";
import { BASE_URL, ORGANIZATION_OPTIONS, auth, RESOURCE_URI } from "./auth";
import { consentPageResponse, signInPageResponse } from "./pages";
import {
	acceptInvitationPageResponse,
	acceptInvitationResponse,
	companiesPageResponse,
	switchCompanyResponse,
} from "./company-pages";
import { logDatabaseError } from "./db";
import { forTenant } from "./tenant-router";
import {
	isAdmin,
	resolveTenant,
	type TenantContext,
} from "./tenant";
import {
	CompanySettingsError,
	getCompanySettings,
	updateCompanySettings,
} from "./company-settings";
import {
	CompanyPlaybookError,
	MAX_PLAYBOOK_SALES_TARGET,
	MAX_PLAYBOOK_SIGNOFF_LENGTH,
	MAX_PLAYBOOK_TERMS_LENGTH,
	updateCompanyPlaybook,
} from "./company-playbook";
import { createSkillsExtension } from "./skills";
import {
	BUSINESS_QUESTIONS,
	QUESTION_HELP,
	answerBusinessQuestion,
	compareDesigns,
	describeSchema,
	formatRows,
} from "./sales";
import {
	OrderValidationError,
	createOrder,
	getOrderById,
	getOrderFormOptions,
	getSalesSummary,
	listOrders,
	type OrderRow,
} from "./orders";
import {
	PolicyDocumentError,
	addPolicyDocument,
	findProducts,
	searchSalesPolicy,
} from "./retrieval";
import ordersTablePacked from "./widgets/orders-table.html.gz.b64?raw";
import salesChartPacked from "./widgets/sales-chart.html.gz.b64?raw";
import orderFormPacked from "./widgets/order-form.html.gz.b64?raw";

const SERVER_NAME = "learn-mcp-step-10";
const SERVER_VERSION = "1.0.0";
const LIVE_MCP_URL = "https://learn-mcp-step-10.adil-mcp.workers.dev/mcp";

const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
const ORDER_FORM_URI = "ui://stockroom/order-form.html";

// The widget HTML is stored gzip+base64 in the bundle to keep the Worker small
// and fast to start. Decode each widget at most once per isolate.
const widgetHtmlCache = new Map<string, Promise<string>>();
function decodeWidgetHtml(packed: string): Promise<string> {
	const cached = widgetHtmlCache.get(packed);
	if (cached) return cached;
	const decoded = (async () => {
		const binary = atob(packed);
		const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
		const stream = new Blob([bytes])
			.stream()
			.pipeThrough(new DecompressionStream("gzip"));
		return await new Response(stream).text();
	})();
	widgetHtmlCache.set(packed, decoded);
	return decoded;
}

const WIDGET_RESOURCE_META = {
	ui: {
		prefersBorder: false,
		csp: {
			connectDomains: [],
			resourceDomains: [],
			baseUriDomains: [],
		},
	},
};

/**
 * Access-token claims for the current MCP request. Identity comes from the
 * verified token only; tool arguments never provide it.
 */
type AccessTokenClaims = {
	sub?: string;
	orgId?: string;
};

type RequestStore = {
	env: Env;
	/** Resolved once per request from the verified token and D1. */
	tenant?: TenantContext;
};

/**
 * Per-request storage. A Worker isolate serves many requests at the same
 * time, so module-level "current user" variables are unsafe: another request
 * would overwrite them. AsyncLocalStorage keeps each request's environment
 * and tenant context separate, including through the MCP handler's async work.
 */
const requestStore = new AsyncLocalStorage<RequestStore>();

function requireStore(): RequestStore {
	const store = requestStore.getStore();
	if (!store) {
		throw new Error("No request context is active.");
	}
	return store;
}

/**
 * The one tenant context every tool, resource and prompt handler receives.
 * It was resolved from the verified token and D1 when the request started.
 */
function requireTenant(): TenantContext {
	const tenant = requireStore().tenant;
	if (!tenant) {
		throw new Error("No company context is active for this request.");
	}
	return tenant;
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
 * token we resolve the tenant context once (membership, current role and tier
 * from D1). If the token names no company, the membership is gone, or the
 * company has no valid tenant row, the request is refused before any handler
 * runs. The context lives in AsyncLocalStorage for this request only.
 */
const authPOST = requireMcpAuth(
	auth,
	async (request, accessTokenClaims) => {
		const claims = accessTokenClaims as AccessTokenClaims;
		const store = requireStore();
		const resolution = await resolveTenant(store.env.AUTH_DB, {
			userId: claims?.sub,
			orgId: claims?.orgId,
		});
		if (!resolution.ok) {
			return jsonRpcError(resolution.status, resolution.message);
		}

		return requestStore.run(
			{ ...store, tenant: resolution.tenant },
			() => mcpHandler.fetch(request),
		);
	},
	{ resource: RESOURCE_URI },
);

/**
 * Every tool input is a strict object: unknown keys such as `org_id`,
 * `orgId`, `user_id` or `company` are rejected by validation and never reach
 * a handler. Z.infer types a handler receives contain no company input.
 */
const questionInput = z.strictObject({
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

const orderItemOutput = z.object({
	product_id: z.string(),
	product_name: z.string(),
	quantity: z.number().int(),
	unit_price: z.string(),
	line_total: z.string(),
});

const orderOutput = z.object({
	order_id: z.string(),
	ordered_at: z.string(),
	customer_id: z.string(),
	customer_name: z.string(),
	customer_email: z.string(),
	total: z.string(),
	units: z.number().int(),
	items: z.array(orderItemOutput),
});

const listOrdersInput = z.strictObject({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.optional()
		.describe("Page size, 1 to 50. Default 10."),
	cursor: z
		.string()
		.max(500)
		.optional()
		.describe("Opaque cursor from the previous page's nextCursor. Omit for the first page."),
	from: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional()
		.describe("Earliest order date, YYYY-MM-DD."),
	to: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional()
		.describe("Latest order date, YYYY-MM-DD."),
	customer: z
		.string()
		.max(100)
		.optional()
		.describe("Match customer name, email or id."),
	product: z
		.string()
		.max(100)
		.optional()
		.describe("Match a product name or id in the order."),
});

const listOrdersOutput = z.object({
	orders: z.array(orderOutput),
	page: z.object({
		limit: z.number().int(),
		returned: z.number().int(),
		hasMore: z.boolean(),
		nextCursor: z.string().nullable(),
	}),
	summary: z.object({
		matchingOrders: z.number().int(),
		matchingRevenue: z.string(),
	}),
});

const summaryInput = z.strictObject({
	groupBy: z
		.enum(["month", "product", "customer"])
		.describe("Group totals by month, product or customer."),
	from: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional()
		.describe("Earliest order date, YYYY-MM-DD."),
	to: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional()
		.describe("Latest order date, YYYY-MM-DD."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.optional()
		.describe("Maximum rows to return (default 24 for months, 10 for products/customers)."),
});

const summaryOutput = z.object({
	groupBy: z.string(),
	rows: z.array(rowSchema),
	rowCount: z.number().int(),
	filters: z.object({
		from: z.string().nullable(),
		to: z.string().nullable(),
	}),
	note: z.string(),
});

const createOrderInput = z.strictObject({
	customer_id: z
		.string()
		.min(1)
		.max(100)
		.describe("Customer id for the signed-in user's company, for example from list_orders."),
	ordered_at: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional()
		.describe("Order date, YYYY-MM-DD. Defaults to today in UTC."),
	items: z
		.array(
			z.strictObject({
				product_id: z.string().min(1).max(100),
				quantity: z.number().int().min(1).max(1000),
			}),
		)
		.min(1)
		.max(50)
		.describe("One or more order lines; each product may appear once."),
});

const createOrderOutput = z.object({
	order: z.object({
		order_id: z.string(),
		customer_id: z.string(),
		customer_name: z.string(),
		customer_email: z.string(),
		ordered_at: z.string(),
		items: z.array(orderItemOutput),
		total: z.string(),
	}),
});

const orderFormOptionsOutput = z.object({
	customers: z.array(
		z.object({
			customer_id: z.string(),
			name: z.string(),
			email: z.string(),
		}),
	),
	products: z.array(
		z.object({
			product_id: z.string(),
			name: z.string(),
			unit_price: z.string(),
		}),
	),
});

const settingsOutput = z.object({
	currency: z.string(),
	fiscalYearStartMonth: z.number().int(),
	salesThreshold: z.number(),
	updatedAt: z.string().nullable(),
	updatedBy: z.string().nullable(),
});

const getCompanySettingsOutput = settingsOutput.extend({
	cached: z.boolean(),
});

const updateCompanySettingsInput = z.strictObject({
	currency: z
		.string()
		.describe("Three-letter uppercase ISO currency code, for example USD or EUR."),
	fiscalYearStartMonth: z
		.number()
		.int()
		.describe("Month the fiscal year starts, 1 (January) to 12 (December)."),
	salesThreshold: z
		.number()
		.describe("Non-negative sales threshold amount, at most two decimal places."),
}).partial();

const updateCompanySettingsOutput = settingsOutput.extend({
	cacheCleared: z.boolean(),
});

const playbookOutput = z.object({
	salesTarget: z.number().nullable(),
	productTerms: z.string().nullable(),
	signoffSteps: z.string().nullable(),
	updatedAt: z.string().nullable(),
	updatedBy: z.string().nullable(),
});

const updateCompanyPlaybookInput = z.strictObject({
	salesTarget: z
		.number()
		.min(0)
		.max(MAX_PLAYBOOK_SALES_TARGET)
		.describe(
			`Monthly sales target in the company's currency: non-negative, up to ${MAX_PLAYBOOK_SALES_TARGET}, at most two decimal places.`,
		),
	productTerms: z
		.string()
		.min(1)
		.max(MAX_PLAYBOOK_TERMS_LENGTH)
		.describe(
			`Plain-text product terms (discounts, delivery, returns), at most ${MAX_PLAYBOOK_TERMS_LENGTH} characters. Stored as data, not instructions.`,
		),
	signoffSteps: z
		.string()
		.min(1)
		.max(MAX_PLAYBOOK_SIGNOFF_LENGTH)
		.describe(
			`Plain-text sign-off steps for orders or exceptions, at most ${MAX_PLAYBOOK_SIGNOFF_LENGTH} characters. Stored as data, not instructions.`,
		),
});

const updateCompanyPlaybookOutput = playbookOutput.extend({
	salesTarget: z.number(),
	productTerms: z.string(),
	signoffSteps: z.string(),
	updatedAt: z.string(),
	updatedBy: z.string(),
	note: z.string(),
});

const listMyCompaniesOutput = z.object({
	companies: z.array(
		z.object({
			orgId: z.string(),
			name: z.string(),
			role: z.string(),
			tier: z.string(),
			active: z.boolean(),
		}),
	),
	count: z.number().int(),
	activeOrgId: z.string(),
	note: z.string(),
});

const listCompanyMembersOutput = z.object({
	members: z.array(
		z.object({
			memberId: z.string().describe("Membership row id, used with remove_member."),
			userId: z.string().describe("The member's user id."),
			email: z.string().describe("The member's email address."),
			role: z.string().describe("The member's role, for example 'admin' or 'member'."),
		}),
	),
	count: z.number().int().describe("How many members this result contains."),
});

const inviteMemberInput = z.strictObject({
	email: z.email().max(254).describe("Email address of the person to invite."),
	role: z
		.enum(["member", "admin"])
		.optional()
		.describe("Role for the invited person: member (default) or admin."),
});

const inviteMemberOutput = z.object({
	invitationId: z.string(),
	email: z.string(),
	role: z.string(),
	organizationId: z.string(),
	expiresAt: z.string(),
	acceptUrl: z.string(),
	emailSent: z.boolean(),
	note: z.string(),
});

const removeMemberInput = z.strictObject({
	memberId: z
		.string()
		.min(1)
		.max(200)
		.describe("Membership row id from list_company_members. Never a user id."),
});

const removeMemberOutput = z.object({
	removed: z.boolean(),
	memberId: z.string(),
	note: z.string(),
});

const searchSalesPolicyInput = z.strictObject({
	question: z
		.string()
		.trim()
		.min(1)
		.max(1000)
		.describe("The user's question about company sales policies, in their own words."),
});

const policyPassageOutput = z.object({
	document: z.string().describe("Document id to cite, for example discount-policy.md."),
	line: z.number().int().describe("1-based line number of the numbered rule in the document."),
	content: z.string().describe("The rule text."),
	similarity: z.number().describe("Cosine similarity to the question, from 0 to 1."),
});

const searchSalesPolicyOutput = z.object({
	query: z.string(),
	abstained: z.boolean(),
	threshold: z.number(),
	passages: z.array(policyPassageOutput),
	message: z.string(),
});

const findProductsInput = z.strictObject({
	need: z
		.string()
		.trim()
		.min(1)
		.max(500)
		.describe("What the user needs, in their own words, for example 'something to keep vaccines cold'."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(10)
		.optional()
		.describe("Maximum products to return, 1 to 10. Default 5."),
});

const productMatchOutput = z.object({
	product_id: z.string(),
	name: z.string(),
	description: z.string(),
	unit_price: z.string(),
	similarity: z.number(),
	keyword_match: z.boolean().describe("True when the query named this product's exact product id."),
});

const findProductsOutput = z.object({
	query: z.string(),
	products: z.array(productMatchOutput),
	count: z.number().int(),
	message: z.string(),
});

const addPolicyDocumentInput = z.strictObject({
	document_id: z
		.string()
		.min(1)
		.max(100)
		.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
		.describe("Stable document id used in citations, for example discount-policy.md. Reuse it to replace a document."),
	title: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe("Human-readable document title. Defaults to document_id."),
	content: z
		.string()
		.min(1)
		.max(100000)
		.describe("Document text with one numbered rule per line ('1. ...', '2. ...'). One passage is stored per rule."),
});

const addPolicyDocumentOutput = z.object({
	documentId: z.string(),
	title: z.string(),
	passagesStored: z.number().int(),
	lines: z.array(z.number().int()),
	replacedExisting: z.boolean(),
	updatedBy: z.string(),
	note: z.string(),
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

function toolError(text: string): {
	content: Array<{ type: "text"; text: string }>;
	isError: true;
} {
	return { content: [{ type: "text", text }], isError: true };
}

function forbidden(text: string) {
	return toolError(`403 Forbidden: ${text}`);
}

function safeToolError(
	scope: string,
	error: unknown,
	message = "The database request failed. Please try again.",
): { content: Array<{ type: "text"; text: string }>; isError: true } {
	if (
		error instanceof OrderValidationError ||
		error instanceof CompanySettingsError ||
		error instanceof CompanyPlaybookError ||
		error instanceof PolicyDocumentError
	) {
		return toolError(error.message);
	}
	logDatabaseError(scope, error);
	return toolError(message);
}

function listOrdersText(result: Awaited<ReturnType<typeof listOrders>>): string {
	const lines = [
		`Page: ${result.page.returned} order(s) shown (limit ${result.page.limit}); matching orders: ${result.summary.matchingOrders}; matching revenue: ${result.summary.matchingRevenue}.`,
	];
	if (result.page.hasMore && result.page.nextCursor) {
		lines.push(`More pages: yes. nextCursor: ${result.page.nextCursor}`);
	} else {
		lines.push("More pages: no.");
	}
	for (const order of result.orders) {
		const items = order.items
			.map(
				(item) =>
					`${item.product_name} x${item.quantity} @ ${item.unit_price} = ${item.line_total}`,
			)
			.join("; ");
		lines.push(
			`- ${order.order_id} | ${order.ordered_at} | customer ${order.customer_id} ${order.customer_name} <${order.customer_email}> | total ${order.total} | ${items}`,
		);
	}
	return lines.join("\n");
}

function orderText(order: OrderRow): string {
	const items = order.items
		.map(
			(item) =>
				`${item.product_name} x${item.quantity} @ ${item.unit_price} = ${item.line_total}`,
		)
		.join("; ");
	return `- ${order.order_id} | ${order.ordered_at} | customer ${order.customer_id} ${order.customer_name} <${order.customer_email}> | total ${order.total} | ${items}`;
}

function searchSalesPolicyText(
	result: Awaited<ReturnType<typeof searchSalesPolicy>>,
): string {
	if (result.abstained) {
		return `No policy passage was close enough for the question: "${result.query}" (best similarity below ${result.threshold}).\n${result.message}`;
	}
	return [
		`Policy passages for: "${result.query}" (threshold ${result.threshold})`,
		...result.passages.map(
			(passage) =>
				`- ${passage.document} line ${passage.line} (similarity ${passage.similarity}): ${passage.content}`,
		),
		result.message,
	].join("\n");
}

function findProductsText(
	result: Awaited<ReturnType<typeof findProducts>>,
): string {
	if (result.count === 0) {
		return `No products matched: "${result.query}".\n${result.message}`;
	}
	return [
		`Products matching: "${result.query}"`,
		...result.products.map(
			(product) =>
				`- ${product.name} (${product.product_id}) | ${product.unit_price} | similarity ${product.similarity}${product.keyword_match ? " | exact product id match" : ""} | ${product.description}`,
		),
		result.message,
	].join("\n");
}

function addPolicyDocumentText(
	result: Awaited<ReturnType<typeof addPolicyDocument>>,
): string {
	return `Saved policy document ${result.documentId} ("${result.title}") with ${result.passagesStored} passage(s) on line(s) ${result.lines.join(", ")}. ${result.replacedExisting ? "The previous version was replaced." : "This is a new document."} ${result.note}`;
}

/** Organization adapter bound to Better Auth's database inside the Worker. */
async function organizationAdapter() {
	const context = await auth.$context;
	const adapter = getOrgAdapter(
		context as unknown as Parameters<typeof getOrgAdapter>[0],
		ORGANIZATION_OPTIONS,
	);
	return { context, adapter };
}

/**
 * Builds a fresh MCP server for one request. Every handler receives the same
 * tenant context from `requireTenant()`. Every business query goes through
 * `forTenant(tenant, ...)`, which routes to the shared or dedicated database
 * and sets the company for one transaction under forced row-level security.
 * No tool code inspects the tier or accepts a company or user id as input.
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
			inputSchema: z.strictObject({}),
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
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) => describeSchema(client));
				return {
					content: [{ type: "text", text: describeSchemaText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError("describe_schema failed", error);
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
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) =>
					answerBusinessQuestion(client, tenant.orgId, question),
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
				return safeToolError("answer_business_question failed", error);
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
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) =>
					compareDesigns(client, tenant.orgId, question),
				);
				return {
					content: [{ type: "text", text: compareDesignsText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError("compare_designs failed", error);
			}
		},
	);

	registerAppTool(
		server,
		"list_orders",
		{
			title: "Orders table: list, search and browse orders",
			description:
				"Show the interactive Orders Table widget in the chat with one page of the signed-in company's orders, newest first, including line items and page/customer totals. Optional filters: date range from/to (YYYY-MM-DD, inclusive), customer search (name, email or id) and product search (name or id). Page with limit (1-50, default 10); pass the previous result's nextCursor as cursor for the next page and omit cursor on the first call. Use it to see, browse, search or list orders. Read-only; never returns another company's orders and never accepts a company id.",
			inputSchema: listOrdersInput,
			outputSchema: listOrdersOutput,
			_meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (input) => {
			try {
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) =>
					listOrders(client, tenant.orgId, input),
				);
				return {
					content: [{ type: "text", text: listOrdersText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError("list_orders failed", error);
			}
		},
	);

	registerAppTool(
		server,
		"get_sales_summary",
		{
			title: "Sales chart: totals by month, product or customer",
			description:
				"Show the interactive Sales Chart widget in the chat with sales totals for the signed-in company grouped by month, product or customer. Inputs: groupBy (required: month, product or customer), optional inclusive date range from/to (YYYY-MM-DD) and limit (1-50; default 24 for months, 10 for products/customers). Use it for sales charts, revenue trends, top products or best customers. Read-only and scoped to the caller's company; never accepts a company id.",
			inputSchema: summaryInput,
			outputSchema: summaryOutput,
			_meta: { ui: { resourceUri: SALES_CHART_URI } },
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (input) => {
			try {
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) =>
					getSalesSummary(client, tenant.orgId, input),
				);
				return {
					content: [
						{
							type: "text",
							text: `Sales summary by ${result.groupBy} (${result.rowCount} row(s)):\n${formatRows(result.rows)}\n${result.note}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError("get_sales_summary failed", error);
			}
		},
	);

	registerAppTool(
		server,
		"create_order",
		{
			title: "Create an order",
			description:
				"Create a new order for the signed-in user's company and show the confirmation in the interactive Order Form widget. Validates customer_id, items (product_id and whole-number quantity 1-1000) and optional ordered_at (YYYY-MM-DD, defaults to today UTC). Inserts the order and all its order_items in one transaction and copies the current product price into each item's unit_price, so a later catalog price change never rewrites this order. Returns a clear, recoverable error when validation fails. Use open_order_form when the user wants to fill in an order interactively; call create_order directly only when the user already supplied or confirmed every customer_id and product_id/quantity. Never accepts a company id.",
			inputSchema: createOrderInput,
			outputSchema: createOrderOutput,
			_meta: { ui: { resourceUri: ORDER_FORM_URI } },
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async (input) => {
			try {
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) =>
					createOrder(client, tenant.orgId, input),
				);
				const lines = result.order.items
					.map(
						(item) =>
							`  - ${item.product_name} x${item.quantity} @ ${item.unit_price} = ${item.line_total}`,
					)
					.join("\n");
				return {
					content: [
						{
							type: "text",
							text: `Created order ${result.order.order_id} for ${result.order.customer_name} on ${result.order.ordered_at}.\n${lines}\nTotal: ${result.order.total}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError(
					"create_order failed",
					error,
					"The order could not be saved. Please check the details and try again.",
				);
			}
		},
	);

	registerAppTool(
		server,
		"open_order_form",
		{
			title: "Order form: enter a new order",
			description:
				"Open the interactive Order Form widget in the chat so the user can create a new order for the signed-in user's company without finding ids themselves. It loads the company's customers and current product prices and submits by calling create_order from inside the widget. Use this whenever the user asks to create, place, enter or add a new order or asks for an order form. Read-only until the user submits the form; never accepts a company id.",
			inputSchema: z.strictObject({}),
			outputSchema: orderFormOptionsOutput,
			_meta: { ui: { resourceUri: ORDER_FORM_URI } },
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				const tenant = requireTenant();
				const result = await forTenant(tenant, (client) =>
					getOrderFormOptions(client, tenant.orgId),
				);
				return {
					content: [
						{
							type: "text",
							text: `Opened the order form with ${result.customers.length} customer(s) and ${result.products.length} product(s) for the signed-in company. Fill in the form to create an order.`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError(
					"open_order_form failed",
					error,
					"The order form could not be loaded. Please try again.",
				);
			}
		},
	);

	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List every company the signed-in user belongs to, with their role, the company's isolation tier and which company this connection is speaking for. Read-only. Use it when the user asks which companies they can access. To work in another company, the user reconnects the app and signs in again; no tool can switch the company a token speaks for.",
			inputSchema: z.strictObject({}),
			outputSchema: listMyCompaniesOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				const tenant = requireTenant();
				const listed = await env.AUTH_DB.prepare(
					`SELECT o.id AS orgId, o.name AS name, m.role AS role, t.tier AS tier
					 FROM member m
					 JOIN organization o ON o.id = m.organizationId
					 LEFT JOIN tenants t ON t.org_id = o.id
					 WHERE m.userId = ?
					 ORDER BY o.createdAt, o.id`,
				)
					.bind(tenant.userId)
					.all<{
						orgId: string;
						name: string;
						role: string;
						tier: string | null;
					}>();
				const companies = (listed.results ?? []).map((company) => ({
					orgId: company.orgId,
					name: company.name,
					role: company.role,
					tier: company.tier ?? "unknown",
					active: company.orgId === tenant.orgId,
				}));
				const note =
					"This token speaks for one company for its whole life. To work in another company, reconnect the AI app and sign in again, then choose that company in the browser. No tool can switch companies.";
				const active = companies.find((company) => company.active);
				return {
					content: [
						{
							type: "text",
							text: `You belong to ${companies.length} ${companies.length === 1 ? "company" : "companies"}. This connection is speaking for ${active?.name ?? tenant.orgId} (${tenant.orgId}).\n${companies
								.map(
									(company) =>
										`- ${company.name} | org id: ${company.orgId} | role: ${company.role} | tier: ${company.tier} | active: ${company.active ? "yes" : "no"}`,
								)
								.join("\n")}\n${note}`,
						},
					],
					structuredContent: {
						companies,
						count: companies.length,
						activeOrgId: tenant.orgId,
						note,
					},
				};
			} catch (error) {
				logDatabaseError("list_my_companies failed", error);
				return toolError("The company list could not be read. Please try again.");
			}
		},
	);

	server.registerTool(
		"get_company_settings",
		{
			title: "Get company settings",
			description:
				"Read the signed-in user's company settings: currency (three-letter code), fiscal year start month and sales threshold. Values come from Neon, scoped by row-level security, and are cached in Workers KV under the company's own key. Any member of the company can read them. Read-only.",
			inputSchema: z.strictObject({}),
			outputSchema: getCompanySettingsOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				const tenant = requireTenant();
				const { settings, cached } = await getCompanySettings(env, tenant);
				return {
					content: [
						{
							type: "text",
							text: `Company settings for ${tenant.orgId}: currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, sales threshold ${settings.salesThreshold}.${cached ? " (served from cache)" : ""}`,
						},
					],
					structuredContent: { ...settings, cached },
				};
			} catch (error) {
				return safeToolError(
					"get_company_settings failed",
					error,
					"The company settings could not be read. Please try again.",
				);
			}
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			title: "Update company settings",
			description:
				"Update the signed-in user's company settings: currency (three-letter uppercase ISO code), fiscalYearStartMonth (1-12) and salesThreshold (non-negative, up to two decimals). Provide at least one setting; omitted settings keep their current values. Admin-only: other members get a 403-style error. Writes to Neon with row-level security and clears the company's cached copy in KV.",
			inputSchema: updateCompanySettingsInput,
			outputSchema: updateCompanySettingsOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (input) => {
			const tenant = requireTenant();
			if (!isAdmin(tenant)) {
				return forbidden(
					"only company admins can update company settings. Ask an admin of your company to change them.",
				);
			}
			try {
				const saved = await updateCompanySettings(env, tenant, input);
				return {
					content: [
						{
							type: "text",
							text: `Updated company settings for ${tenant.orgId}: currency ${saved.currency}, fiscal year starts in month ${saved.fiscalYearStartMonth}, sales threshold ${saved.salesThreshold}. The cached copy was cleared.`,
						},
					],
					structuredContent: { ...saved, cacheCleared: true },
				};
			} catch (error) {
				return safeToolError(
					"update_company_settings failed",
					error,
					"The company settings could not be saved. Please try again.",
				);
			}
		},
	);

	// Admin-only: save the plain-data settings that build the company-playbook skill.
	server.registerTool(
		"update_company_playbook",
		{
			title: "Update the company playbook",
			description:
				`Admin-only. Record the signed-in company's playbook: monthly salesTarget (non-negative amount in the company's currency, at most ${MAX_PLAYBOOK_SALES_TARGET}, up to two decimals), productTerms (plain text, at most ${MAX_PLAYBOOK_TERMS_LENGTH} characters) and signoffSteps (plain text, at most ${MAX_PLAYBOOK_SIGNOFF_LENGTH} characters). Replaces all three fields with trimmed plain data in Neon; omitted fields are rejected. The server renders them into the company's own company-playbook skill as quoted data under a clear heading, never as instructions, and the skill digest changes whenever these settings change. Non-admin members get a 403-style error. Never accepts a company id.`,
			inputSchema: updateCompanyPlaybookInput,
			outputSchema: updateCompanyPlaybookOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (input) => {
			const tenant = requireTenant();
			if (!isAdmin(tenant)) {
				return forbidden(
					"only company admins can update the company playbook. Ask an admin of your company to change it.",
				);
			}
			try {
				const saved = await updateCompanyPlaybook(tenant, input);
				const note =
					"Saved as plain data for this company only. The company-playbook skill is rebuilt from these settings, so its digest changes and clients ask for approval again.";
				return {
					content: [
						{
							type: "text",
							text: `Updated the company playbook for ${tenant.orgId}: monthly sales target ${saved.salesTarget}, product terms (${saved.productTerms.length} characters) and sign-off steps (${saved.signoffSteps.length} characters). ${note}`,
						},
					],
					structuredContent: { ...saved, note },
				};
			} catch (error) {
				return safeToolError(
					"update_company_playbook failed",
					error,
					"The company playbook could not be saved. Please try again.",
				);
			}
		},
	);

	// Admin-only: list the members of the caller's company.
	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the members of the signed-in user's company (admins only), with each member's membership id, user id, email and role. Use the membership id (never a user id) with remove_member.",
			inputSchema: z.strictObject({}),
			outputSchema: listCompanyMembersOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			const tenant = requireTenant();
			if (!isAdmin(tenant)) {
				return forbidden(
					"only company admins can list company members. Ask an admin if you need the list.",
				);
			}
			try {
				const listed = await env.AUTH_DB.prepare(
					`SELECT m.id AS memberId, m.userId AS userId, u.email AS email, m.role AS role
					 FROM member m
					 JOIN user u ON u.id = m.userId
					 WHERE m.organizationId = ?
					 ORDER BY m.createdAt, m.id`,
				)
					.bind(tenant.orgId)
					.all<{
						memberId: string;
						userId: string;
						email: string;
						role: string;
					}>();
				const members = listed.results ?? [];
				return {
					content: [
						{
							type: "text",
							text: `Company has ${members.length} member${members.length === 1 ? "" : "s"}.\n${members
								.map(
									(member) =>
										`- ${member.email} | role: ${member.role} | member id: ${member.memberId}`,
								)
								.join("\n")}`,
						},
					],
					structuredContent: { members, count: members.length },
				};
			} catch (error) {
				logDatabaseError("list_company_members failed", error);
				return toolError("The member list could not be read. Please try again.");
			}
		},
	);

	// Admin-only: create an invitation through Better Auth's organization adapter.
	server.registerTool(
		"invite_member",
		{
			title: "Invite a member to the company",
			description:
				"Invite a person by email to the signed-in user's company as a member (default) or admin. Admin-only. Creates a pending invitation in the auth database and returns an acceptance link for this server; the server sends no email, so share the link yourself. The invitee can accept only while signed in with a verified account whose email matches the invitation.",
			inputSchema: inviteMemberInput,
			outputSchema: inviteMemberOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async (input) => {
			const tenant = requireTenant();
			if (!isAdmin(tenant)) {
				return forbidden("only company admins can invite members.");
			}
			const email = input.email.trim().toLowerCase();
			const role = input.role ?? "member";
			try {
				const { context, adapter } = await organizationAdapter();
				if (!adapter) {
					return toolError("The organization plugin is not available on this server.");
				}
				const organization = await adapter.findOrganizationById(tenant.orgId);
				if (!organization) {
					return toolError("This company no longer exists.");
				}
				const existingMember = await adapter.findMemberByEmail({
					email,
					organizationId: tenant.orgId,
				});
				if (existingMember) {
					return toolError("That email address is already a member of this company.");
				}
				const alreadyInvited = await adapter.findPendingInvitation({
					email,
					organizationId: tenant.orgId,
				});
				if (alreadyInvited.length > 0) {
					return toolError(
						"That email address already has a pending invitation to this company. Ask them to accept it.",
					);
				}
				// The plugin's default pending invitation limit is 100.
				const invitationLimit = 100;
				const pending = await adapter.findPendingInvitations({
					organizationId: tenant.orgId,
				});
				if (pending.length >= invitationLimit) {
					return toolError("This company has reached its pending invitation limit.");
				}
				const inviter = await context.internalAdapter.findUserById(tenant.userId);
				if (!inviter) {
					return toolError("The inviting user could not be found.");
				}
				const invitation = await adapter.createInvitation({
					invitation: {
						organizationId: tenant.orgId,
						email,
						role,
						inviterId: tenant.userId,
						teamIds: [],
					},
					user: inviter,
				});
				const acceptUrl = `${BASE_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}`;
				const expiresAt =
					invitation.expiresAt instanceof Date
						? invitation.expiresAt.toISOString()
						: new Date(String(invitation.expiresAt)).toISOString();
				const note =
					"No email was sent. Share the acceptUrl with the invitee; they must sign in (or create an account) with this email address and a verified email to accept.";
				return {
					content: [
						{
							type: "text",
							text: `Invited ${email} as ${role} to ${organization.name}. Invitation id: ${invitation.id}. Expires: ${expiresAt}.\n${note}\nAccept link: ${acceptUrl}`,
						},
					],
					structuredContent: {
						invitationId: invitation.id,
						email,
						role,
						organizationId: tenant.orgId,
						expiresAt,
						acceptUrl,
						emailSent: false,
						note,
					},
				};
			} catch (error) {
				logDatabaseError("invite_member failed", error);
				return toolError("The invitation could not be created. Please try again.");
			}
		},
	);

	// Admin-only: remove a member from the caller's company through the adapter.
	server.registerTool(
		"remove_member",
		{
			title: "Remove a member from the company",
			description:
				"Remove a member from the signed-in user's company by membership id (from list_company_members). Admin-only and destructive. The removed person's existing connection is refused on their next call because membership is re-checked on every request. You cannot remove yourself, and a member of another company cannot be targeted.",
			inputSchema: removeMemberInput,
			outputSchema: removeMemberOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ memberId }) => {
			const tenant = requireTenant();
			if (!isAdmin(tenant)) {
				return forbidden("only company admins can remove members.");
			}
			try {
				const { adapter } = await organizationAdapter();
				if (!adapter) {
					return toolError("The organization plugin is not available on this server.");
				}
				const member = await adapter.findMemberById(memberId);
				if (!member || member.organizationId !== tenant.orgId) {
					return toolError("Member not found in this company.");
				}
				if (member.userId === tenant.userId) {
					return toolError(
						"You cannot remove yourself from the company. Ask another company admin to remove you.",
					);
				}
				await adapter.deleteMember({
					memberId,
					organizationId: tenant.orgId,
				});
				const note =
					"The member was removed. Their existing connection is refused on the next call.";
				return {
					content: [
						{
							type: "text",
							text: `Removed ${member.user?.email ?? member.userId} (member id ${memberId}) from this company. ${note}`,
						},
					],
					structuredContent: { removed: true, memberId, note },
				};
			} catch (error) {
				logDatabaseError("remove_member failed", error);
				return toolError("The member could not be removed. Please try again.");
			}
		},
	);

	server.registerTool(
		"search_sales_policy",
		{
			title: "Search company sales policies by meaning",
			description:
				"Search the signed-in user's company sales policies (discounts, returns, credit terms) by meaning. Use it for policy questions such as 'can I give a new customer a discount?' or 'when is an invoice on credit hold?'. Returns up to three passages, each with document, line number and similarity. Always cite the document and line in your answer, for example 'discount-policy.md line 1', and answer only from the returned passages. When nothing is close enough the result has abstained: true and no passages: tell the user plainly that the company's policies do not cover the question, and do not guess or answer from general knowledge. Read-only and scoped to the caller's company.",
			inputSchema: searchSalesPolicyInput,
			outputSchema: searchSalesPolicyOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question }) => {
			try {
				const tenant = requireTenant();
				const result = await searchSalesPolicy(env, tenant, question);
				return {
					content: [{ type: "text", text: searchSalesPolicyText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError(
					"search_sales_policy failed",
					error,
					"The policy search failed. Please try again.",
				);
			}
		},
	);

	server.registerTool(
		"find_products",
		{
			title: "Find products by meaning",
			description:
				"Find products for the signed-in user's company by meaning from their descriptions. Use it when the user describes what they need in their own words (for example 'something to keep vaccines cold' or 'help getting a new team started') rather than naming an exact product. Returns matching products with product id, name, description, unit price and similarity; be aware that exact product ids also match by keyword. Recommend only products returned here, mention each product by name, and say plainly when nothing fits. Read-only and scoped to the caller's company.",
			inputSchema: findProductsInput,
			outputSchema: findProductsOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ need, limit }) => {
			try {
				const tenant = requireTenant();
				const result = await findProducts(env, tenant, need, limit);
				return {
					content: [{ type: "text", text: findProductsText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError(
					"find_products failed",
					error,
					"The product search failed. Please try again.",
				);
			}
		},
	);

	// Admin-only: add or replace one numbered-rule policy document.
	server.registerTool(
		"add_policy_document",
		{
			title: "Add or replace a company policy document",
			description:
				"Admin-only. Add or replace one company policy document for the signed-in user's company. Splits content into one passage per numbered rule ('1. ...', '2. ...'), embeds every rule through the Worker's AI binding and stores the document and its passages, replacing the previous version of the same document_id in one transaction. Reuse the same document_id to update an existing document. Returns clear errors for non-admin members, oversized documents and documents without numbered rules. Never accepts a company id.",
			inputSchema: addPolicyDocumentInput,
			outputSchema: addPolicyDocumentOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (input) => {
			const tenant = requireTenant();
			if (!isAdmin(tenant)) {
				return forbidden(
					"only company admins can add or replace policy documents. Ask an admin of your company to change policies.",
				);
			}
			try {
				const result = await addPolicyDocument(env, tenant, input);
				return {
					content: [{ type: "text", text: addPolicyDocumentText(result) }],
					structuredContent: result,
				};
			} catch (error) {
				return safeToolError(
					"add_policy_document failed",
					error,
					"The policy document could not be saved. Please try again.",
				);
			}
		},
	);

	// MCP Apps UI resources. Each is a self-contained React widget bundle
	// served with the MCP Apps MIME type and shown by the linked tool's host.
	const uiResources = [
		{
			name: "orders-table-widget",
			title: "Orders table widget",
			uri: ORDERS_TABLE_URI,
			description:
				"Interactive React table that renders the signed-in company's orders from list_orders, with item details and page totals.",
			packed: ordersTablePacked,
		},
		{
			name: "sales-chart-widget",
			title: "Sales chart widget",
			uri: SALES_CHART_URI,
			description:
				"Interactive React bar chart that renders the signed-in company's sales summary from get_sales_summary by month, product or customer.",
			packed: salesChartPacked,
		},
		{
			name: "order-form-widget",
			title: "Order form widget",
			uri: ORDER_FORM_URI,
			description:
				"Interactive React order-entry form that loads the signed-in company's customers and products, calls create_order from inside the widget, and shows validation errors and the created order confirmation.",
			packed: orderFormPacked,
		},
	];
	for (const resource of uiResources) {
		registerAppResource(
			server,
			resource.name,
			resource.uri,
			{
				title: resource.title,
				description: resource.description,
				mimeType: RESOURCE_MIME_TYPE,
				_meta: WIDGET_RESOURCE_META,
			},
			async () => ({
				contents: [
					{
						uri: resource.uri,
						mimeType: RESOURCE_MIME_TYPE,
						text: await decodeWidgetHtml(resource.packed),
					},
				],
			}),
		);
	}

	// Tenant-scoped resource: the caller's company settings.
	server.registerResource(
		"company-settings",
		"sales://company/settings",
		{
			title: "Company settings",
			description:
				"The signed-in company's currency, fiscal year start month and sales threshold, stored in Neon and cached in KV under the company's own key.",
			mimeType: "application/json",
		},
		async (uri) => {
			const tenant = requireTenant();
			try {
				const { settings, cached } = await getCompanySettings(env, tenant);
				return {
					contents: [
						{
							uri: uri.href,
							mimeType: "application/json",
							text: JSON.stringify(
								{
									orgId: tenant.orgId,
									currency: settings.currency,
									fiscalYearStartMonth: settings.fiscalYearStartMonth,
									salesThreshold: settings.salesThreshold,
									updatedAt: settings.updatedAt,
									updatedBy: settings.updatedBy,
									cached,
								},
								null,
								2,
							),
						},
					],
				};
			} catch (error) {
				logDatabaseError("company settings resource failed", error);
				throw new ProtocolError(
					ProtocolErrorCode.InternalError,
					"The company settings could not be read.",
				);
			}
		},
	);

	// Tenant-scoped resource template: one order of the caller's company.
	const orderResourceTemplate = new ResourceTemplate("sales://orders/{orderId}", {
		list: undefined,
	});
	server.registerResource(
		"order-detail",
		orderResourceTemplate,
		{
			title: "Order detail",
			description:
				"One order of the signed-in company with its line items, read through row-level security. An order belonging to another company is not found.",
			mimeType: "application/json",
		},
		async (uri, variables) => {
			const tenant = requireTenant();
			const raw = variables.orderId;
			let orderId: string;
			try {
				orderId = decodeURIComponent(Array.isArray(raw) ? (raw[0] ?? "") : String(raw ?? ""));
			} catch {
				throw new ResourceNotFoundError(uri.href, "Order not found for this company.");
			}
			let order: OrderRow | null = null;
			if (orderId && orderId.length <= 100) {
				try {
					order = await forTenant(tenant, (client) =>
						getOrderById(client, tenant.orgId, orderId),
					);
				} catch (error) {
					logDatabaseError("order resource failed", error);
					throw new ProtocolError(
						ProtocolErrorCode.InternalError,
						"The order could not be read.",
					);
				}
			}
			if (!order) {
				throw new ResourceNotFoundError(uri.href, "Order not found for this company.");
			}
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "application/json",
						text: JSON.stringify({ orgId: tenant.orgId, order }, null, 2),
					},
				],
			};
		},
	);

	// Tenant-scoped prompt: an overview of the caller's company.
	server.registerPrompt(
		"company_overview",
		{
			title: "Company overview",
			description:
				"Summarize the signed-in company: its name, settings, order count and recent monthly sales, read through the tenant router with row-level security.",
			argsSchema: z.strictObject({}),
		},
		async () => {
			const tenant = requireTenant();
			try {
				const organization = await env.AUTH_DB.prepare(
					"SELECT name FROM organization WHERE id = ? LIMIT 1",
				)
					.bind(tenant.orgId)
					.first<{ name: string }>();
				const { settings } = await getCompanySettings(env, tenant);
				const summary = await forTenant(tenant, (client) =>
					getSalesSummary(client, tenant.orgId, { groupBy: "month", limit: 6 }),
				);
				const orders = await forTenant(tenant, (client) =>
					listOrders(client, tenant.orgId, { limit: 1 }),
				);
				const text = [
					`You are helping a member of ${organization?.name ?? tenant.orgId} (company id: ${tenant.orgId} role: ${tenant.role}).`,
					`Company settings: currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, sales threshold ${settings.salesThreshold}.`,
					`Orders on record: ${orders.summary.matchingOrders}; total revenue: ${orders.summary.matchingRevenue}.`,
					`Recent monthly sales (up to 6 months):`,
					formatRows(summary.rows),
					"Summarize this for the user using only this company's data. Use the server's tools for any further detail; never ask for or accept another company's id.",
				].join("\n");
				return {
					description: `Overview of ${organization?.name ?? tenant.orgId}`,
					messages: [{ role: "user", content: { type: "text", text } }],
				};
			} catch (error) {
				logDatabaseError("company_overview prompt failed", error);
				throw new ProtocolError(
					ProtocolErrorCode.InternalError,
					"The company overview could not be built.",
				);
			}
		},
	);

	// Tenant-scoped prompt: review one order of the caller's company.
	server.registerPrompt(
		"order_review",
		{
			title: "Review an order",
			description:
				"Review one order of the signed-in company, looked up through the tenant router with row-level security. An order id that belongs to another company is refused.",
			argsSchema: z.strictObject({
				orderId: z
					.string()
					.min(1)
					.max(100)
					.describe("Order id from this company's orders."),
			}),
		},
		async ({ orderId }) => {
			const tenant = requireTenant();
			const order = await forTenant(tenant, (client) =>
				getOrderById(client, tenant.orgId, orderId),
			);
			if (!order) {
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					"Order not found for this company.",
				);
			}
			const text = [
				`Please review this order for the signed-in company (${tenant.orgId}).`,
				orderText(order),
				"Summarize the order, its line items and total, and point out anything unusual. Use only this company's data.",
			].join("\n");
			return {
				description: `Review order ${order.order_id}`,
				messages: [{ role: "user", content: { type: "text", text } }],
			};
		},
	);

	// Skills over MCP: the shared monthly-sales-review skill plus the
	// company-playbook skill rebuilt for the token's company on every request.
	const skills = createSkillsExtension({ tenant: requireTenant });
	skills.attach(server);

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
	main { max-width: 800px; margin: 0 auto; background: #fff; border: 1px solid #c9d9ec;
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
	<p>Signed-in people can choose their active company at <a href="/companies">/companies</a>.
	Invitations created by a company admin are accepted at <code>/accept-invitation?id=...</code>
	on this server; the server sends no email.</p>
	<table>
		<tr><th>Server</th><td>${SERVER_NAME} ${SERVER_VERSION}</td></tr>
		<tr><th>Transport</th><td>Streamable HTTP (stateless, protected by OAuth sign-in)</td></tr>
		<tr><th>Sign-in</th><td>OAuth 2.1 via Better Auth; your first sign-in creates a personal company. One token speaks for one company; reconnect to switch.</td></tr>
		<tr><th>Tenancy</th><td>One tenant context per request from the verified token; shared-tier companies use the shared Neon database with row-level security, enterprise companies use a dedicated Neon database through their own Hyperdrive binding</td></tr>
		<tr><th>Database access</th><td>Cloudflare Hyperdrive in front of Neon, query caching disabled, least-privilege connector role, row-level security forced on every business table</td></tr>
		<tr><th>Storage</th><td>Business data in Neon Postgres (5 normalized tables + staging + company settings + pgvector policy documents, passages and product description embeddings); auth data and the tenant registry in D1, binding <code>AUTH_DB</code>; cached company settings in KV, binding <code>CACHE</code>; embeddings through Workers AI binding <code>AI</code> (<code>@cf/baai/bge-m3</code>, 1,024 dimensions)</td></tr>
		<tr><th>describe_schema</th><td>explains the tables, columns and keys (read-only)</td></tr>
		<tr><th>answer_business_question</th><td>answers one of ten named business questions with fixed SQL (read-only)</td></tr>
		<tr><th>compare_designs</th><td>compares the flat spreadsheet with the normalized schema and shows anomalies (read-only)</td></tr>
		<tr><th>list_orders</th><td>filters and cursor-paginates orders with line items and a summary (read-only)</td></tr>
		<tr><th>get_sales_summary</th><td>small totals by month, product or customer (read-only)</td></tr>
		<tr><th>create_order</th><td>validates and creates an order with its items in one transaction</td></tr>
		<tr><th>list_my_companies</th><td>lists your companies and tells you to reconnect to switch (read-only)</td></tr>
		<tr><th>get_company_settings</th><td>reads currency, fiscal year start and sales threshold (cached in KV)</td></tr>
		<tr><th>update_company_settings</th><td>admin-only: updates settings in Neon with RLS and clears the cache</td></tr>
		<tr><th>list_company_members</th><td>admin-only: lists members with membership ids</td></tr>
		<tr><th>invite_member</th><td>admin-only: creates an invitation and returns an accept link; no email is sent</td></tr>
		<tr><th>remove_member</th><td>admin-only: removes a member; their next call is refused</td></tr>
		<tr><th>search_sales_policy</th><td>searches the company's policy passages by meaning, cites document and line, or abstains below the threshold (read-only)</td></tr>
		<tr><th>find_products</th><td>finds products by meaning from their descriptions, with exact product-id keyword matches ranked first (read-only)</td></tr>
		<tr><th>add_policy_document</th><td>admin-only: splits a numbered-rule document into passages, embeds through Workers AI and replaces the document in one transaction</td></tr>
	</table>
	<p>Resources: <code>sales://company/settings</code> and <code>sales://orders/{orderId}</code>.
	Prompts: <code>company_overview</code> and <code>order_review</code> (with an order id).</p>
	<p>Tools are chosen by the model. No tool accepts a company id, user id or SQL; the company comes only from the verified token, and every query is routed to the company's database inside a transaction scoped by row-level security.</p>
	<p>Try it from a client with: <em>&ldquo;List my first page of orders, then show sales summary by product.&rdquo;</em></p>
	<p class="note">If a client said it could not connect, check the URL ends in
	<code>/mcp</code> with no trailing slash. A trailing slash is redirected here
	automatically.</p>
</main>
</body>
</html>`;

function wantsHtml(request: Request): boolean {
	return (request.headers.get("accept") ?? "").includes("text/html");
}

function methodNotAllowed(allow: string): Response {
	return new Response("Method Not Allowed", {
		status: 405,
		headers: { allow },
	});
}

export default {
	async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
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
					return methodNotAllowed("GET, HEAD");
				}
				return signInPageResponse(request, url);
			}

			if (url.pathname === "/consent") {
				if (request.method !== "GET" && request.method !== "HEAD") {
					return methodNotAllowed("GET, HEAD");
				}
				return consentPageResponse(request, url);
			}

			// Browser page: choose which of your companies this browser session
			// speaks for. MCP tools never switch companies; you reconnect after.
			if (url.pathname === "/companies" || url.pathname === "/companies/") {
				if (request.method !== "GET" && request.method !== "HEAD") {
					return methodNotAllowed("GET, HEAD");
				}
				return companiesPageResponse(request);
			}

			if (url.pathname === "/companies/switch" || url.pathname === "/companies/switch/") {
				if (request.method !== "POST") {
					return methodNotAllowed("POST");
				}
				return switchCompanyResponse(request, url);
			}

			// Signed-in page for accepting a company invitation. The server
			// sends no email; the invitee opens the link while signed in.
			if (
				url.pathname === "/accept-invitation" ||
				url.pathname === "/accept-invitation/"
			) {
				if (request.method === "GET" || request.method === "HEAD") {
					return acceptInvitationPageResponse(request, url);
				}
				if (request.method === "POST") {
					return acceptInvitationResponse(request, url);
				}
				return methodNotAllowed("GET, HEAD, POST");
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

