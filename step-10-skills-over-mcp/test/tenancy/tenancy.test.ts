import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runTenantTransaction } from "../../src/db";
import { queryHasTenantFilter } from "../../src/query-check";
import { copyDemoCompany } from "../../src/seed";
import { tenantConnectionString } from "../../src/tenant-router";
import {
	BASE_URL,
	Browser,
	addMembership,
	authorizeAndExchange,
	callTool,
	createCaller,
	createOAuthClient,
	markEmailVerified,
	rpcWithToken,
	setTenantTier,
	signUp,
	type CallerSetup,
	type JsonRpcResponse,
	type McpCaller,
	type TestUser,
} from "../helpers";

const neon = env as unknown as {
	NEON_DATABASE_URL: string;
	NEON_ENTERPRISE_DATABASE_URL: string;
};
const sharedUrl = neon.NEON_DATABASE_URL;
const enterpriseUrl = neon.NEON_ENTERPRISE_DATABASE_URL;

const B_ONLY_ORDER = "B-ONLY-9001";
const SHARED_B_ORDER = "SHARED-B-9001";
const B_ONLY_CUSTOMER = "cus_b_only";
const B_ONLY_PRODUCT = "prd_b_only";
const B_MODIFIED_ORDER_DATE = "2024-01-02";

const FORBIDDEN_INPUT_NAMES = [
	"org_id",
	"orgId",
	"organizationId",
	"user_id",
	"userId",
	"company",
	"company_id",
	"companyId",
	"tenant",
	"tenant_id",
	"tenantId",
];

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

let alice: CallerSetup;
let bob: CallerSetup;
let orgA: string;
let orgB: string;
let aliceMemberId: string;
let bobMemberId: string;

type ListedOrder = {
	order_id: string;
	ordered_at: string;
	customer_id: string;
	total: string;
};

type ToolResult = JsonRpcResponse["result"];

async function withOwner<T>(
	databaseUrl: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const client = new Client({ connectionString: databaseUrl });
	client.on("error", () => {});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		await client.end().catch(() => {});
	}
}

async function seedCompany(databaseUrl: string, orgId: string) {
	return withOwner(databaseUrl, (client) => copyDemoCompany(client, orgId));
}

async function membershipId(orgId: string, userId: string): Promise<string> {
	const row = await env.AUTH_DB.prepare(
		"SELECT id FROM member WHERE organizationId = ? AND userId = ?",
	)
		.bind(orgId, userId)
		.first<{ id: string }>();
	expect(row?.id, `membership ${orgId}/${userId}`).toBeTruthy();
	return row!.id;
}

async function callerForCompany(
	user: TestUser,
	orgId: string,
): Promise<McpCaller> {
	// Simulate the user having chosen this company in their browser session
	// before reconnecting the AI app (what /companies/switch does).
	await env.AUTH_DB.prepare(
		"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
	)
		.bind(orgId, user.userId)
		.run();
	const client = await createOAuthClient(user.browser);
	const tokens = await authorizeAndExchange({
		client,
		user,
		browser: user.browser,
	});
	expect(tokens.claims.sub).toBe(user.userId);
	expect(tokens.claims.orgId).toBe(orgId);
	return { token: tokens.accessToken, userId: user.userId, orgId };
}

async function activeOrganizationId(userId: string): Promise<string | null> {
	const rows = await env.AUTH_DB.prepare(
		"SELECT DISTINCT activeOrganizationId AS orgId FROM session WHERE userId = ?",
	)
		.bind(userId)
		.all<{ orgId: string | null }>();
	expect(rows.results?.length).toBeGreaterThan(0);
	const active = [...new Set((rows.results ?? []).map((row) => row.orgId))];
	expect(active).toHaveLength(1);
	return active[0] ?? null;
}

async function listOrders(caller: McpCaller, limit = 50): Promise<ListedOrder[]> {
	const result = await callTool(caller, "list_orders", { limit });
	expect(result?.isError, JSON.stringify(result)).toBeUndefined();
	return (result?.structuredContent?.orders ?? []) as ListedOrder[];
}

function resourceJson(result: ToolResult): Record<string, unknown> {
	const text = result?.contents?.[0]?.text;
	expect(text, "resource has JSON text").toBeTruthy();
	return JSON.parse(text!) as Record<string, unknown>;
}

function promptText(result: ToolResult): string {
	return result?.messages?.[0]?.content?.text ?? "";
}

function pathOf(url: string): string {
	const parsed = new URL(url);
	return `${parsed.pathname}${parsed.search}`;
}

beforeAll(async () => {
	alice = await createCaller({
		email: `alice-${suffix}@example.com`,
		name: "Alice Admin",
	});
	bob = await createCaller({
		email: `bob-${suffix}@example.com`,
		name: "Bob Admin",
	});
	orgA = alice.caller.orgId;
	orgB = bob.caller.orgId;
	expect(orgA).not.toBe(orgB);

	// Company A stays on the shared tier. Company B is promoted to the
	// dedicated enterprise tier through the tenant registry only.
	await setTenantTier(orgB, "enterprise");

	// Seed A in the shared database and B in the dedicated enterprise DB.
	const countsA = await seedCompany(sharedUrl, orgA);
	expect(countsA["public.orders"]).toBe(23);
	const countsB = await seedCompany(enterpriseUrl, orgB);
	expect(countsB["public.orders"]).toBe(23);

	// The shared database also gets rows labelled with org B: a decoy settings
	// row and a decoy order. B's tools must never reach them (the router sends
	// B to its dedicated DB) and A's RLS must never expose them.
	await withOwner(sharedUrl, async (client) => {
		await client.query(
			`INSERT INTO public.company_settings
				(org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
			 VALUES ($1, 'GBP', 12, 111.00, 'shared-decoy')`,
			[orgB],
		);
		await client.query(
			`INSERT INTO public.customers (org_id, customer_id, name, email, city)
			 VALUES ($1, 'cus_shared_b', 'Shared B Customer', 'shared-b@example.com', 'Karachi')`,
			[orgB],
		);
		await client.query(
			`INSERT INTO public.categories (org_id, category_id, name)
			 VALUES ($1, 'cat_shared_b', 'Shared B Category')`,
			[orgB],
		);
		await client.query(
			`INSERT INTO public.products (org_id, product_id, name, unit_price, category_id)
			 VALUES ($1, 'prd_shared_b', 'Shared B Product', 1.00, 'cat_shared_b')`,
			[orgB],
		);
		await client.query(
			`INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
			 VALUES ($1, $2, 'cus_shared_b', '2025-01-01')`,
			[orgB, SHARED_B_ORDER],
		);
		await client.query(
			`INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
			 VALUES ($1, $2, 'prd_shared_b', 1, 1.00)`,
			[orgB, SHARED_B_ORDER],
		);
	});

	// B's dedicated enterprise DB gets rows only it can have: a B-only order,
	// a B-only customer and product, and a distinct date on its copy of
	// ORD-1001 (the id also exists in A's data).
	await withOwner(enterpriseUrl, async (client) => {
		await client.query(
			`INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
			 SELECT $1, $2, customer_id, '2025-12-31'
			 FROM public.orders WHERE org_id = $1 AND order_id = 'ORD-1001'`,
			[orgB, B_ONLY_ORDER],
		);
		await client.query(
			`INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
			 SELECT $1, $2, product_id, 1, unit_price
			 FROM public.order_items WHERE org_id = $1 AND order_id = 'ORD-1001'
			 LIMIT 1`,
			[orgB, B_ONLY_ORDER],
		);
		await client.query(
			`INSERT INTO public.customers (org_id, customer_id, name, email, city)
			 VALUES ($1, $2, 'B Only Customer', 'b-only@example.com', 'Lahore')`,
			[orgB, B_ONLY_CUSTOMER],
		);
		await client.query(
			`INSERT INTO public.categories (org_id, category_id, name)
			 VALUES ($1, 'cat_b_only', 'B Only Category')`,
			[orgB],
		);
		await client.query(
			`INSERT INTO public.products (org_id, product_id, name, unit_price, category_id)
			 VALUES ($1, $2, 'B Only Product', 42.00, 'cat_b_only')`,
			[orgB, B_ONLY_PRODUCT],
		);
		await client.query(
			`INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
			 VALUES ($1, $2, $3, 1, 42.00)`,
			[orgB, B_ONLY_ORDER, B_ONLY_PRODUCT],
		);
		await client.query(
			`UPDATE public.orders SET ordered_at = $2::date
			 WHERE org_id = $1 AND order_id = 'ORD-1001'`,
			[orgB, B_MODIFIED_ORDER_DATE],
		);
	});

	// Each admin saves their own company's settings through the tools. A's
	// write must land in the shared DB, B's in the dedicated enterprise DB.
	const aSaved = await callTool(alice.caller, "update_company_settings", {
		currency: "USD",
		fiscalYearStartMonth: 1,
		salesThreshold: 5000,
	});
	expect(aSaved?.isError, JSON.stringify(aSaved)).toBeUndefined();
	const bSaved = await callTool(bob.caller, "update_company_settings", {
		currency: "EUR",
		fiscalYearStartMonth: 7,
		salesThreshold: 750000,
	});
	expect(bSaved?.isError, JSON.stringify(bSaved)).toBeUndefined();

	aliceMemberId = await membershipId(orgA, alice.caller.userId);
	bobMemberId = await membershipId(orgB, bob.caller.userId);
});

afterAll(async () => {
	// Remove the planted test data from the throwaway databases.
	await withOwner(sharedUrl, async (client) => {
		await client.query("DELETE FROM public.order_items WHERE org_id = $1", [orgB]);
		await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgB]);
		await client.query("DELETE FROM public.products WHERE org_id = $1", [orgB]);
		await client.query("DELETE FROM public.categories WHERE org_id = $1", [orgB]);
		await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgB]);
		await client.query("DELETE FROM public.company_settings WHERE org_id = $1", [orgB]);
	}).catch(() => {});
});

describe("tenant routing and the company registry", () => {
	it("lists only the caller's companies with their tier and has no switch tool", async () => {
		const aliceCompanies = await callTool(alice.caller, "list_my_companies", {});
		expect(aliceCompanies?.isError).toBeUndefined();
		expect(aliceCompanies?.structuredContent).toMatchObject({
			activeOrgId: orgA,
			count: 1,
		});
		expect(aliceCompanies?.structuredContent?.companies).toEqual([
			{
				orgId: orgA,
				name: "Alice Admin's company",
				role: "admin",
				tier: "shared",
				active: true,
			},
		]);
		expect(String(aliceCompanies?.structuredContent?.note)).toMatch(/reconnect/i);
		expect(String(aliceCompanies?.structuredContent?.note)).toMatch(/No tool can switch/i);

		const bobCompanies = await callTool(bob.caller, "list_my_companies", {});
		expect(bobCompanies?.structuredContent).toMatchObject({
			activeOrgId: orgB,
			count: 1,
		});
		expect(bobCompanies?.structuredContent?.companies).toEqual([
			{
				orgId: orgB,
				name: "Bob Admin's company",
				role: "admin",
				tier: "enterprise",
				active: true,
			},
		]);

		const listed = await rpcWithToken(alice.caller, "tools/list", {});
		const names = (listed.body.result?.tools ?? []).map((tool) => tool.name);
		expect(names).not.toContain("switch_company");
		expect(names).not.toContain("switch_active_company");
		expect(names).toEqual(
			expect.arrayContaining([
				"list_my_companies",
				"get_company_settings",
				"update_company_settings",
				"invite_member",
				"remove_member",
				"list_company_members",
			]),
		);
	});

	it("routes A to the shared database and B to the dedicated enterprise database", async () => {
		const shared = new URL(tenantConnectionString({ databaseBinding: "HYPERDRIVE" }));
		const enterprise = new URL(
			tenantConnectionString({ databaseBinding: "HYPERDRIVE_ENTERPRISE" }),
		);
		expect(`${shared.host}${shared.pathname}`).not.toBe(
			`${enterprise.host}${enterprise.pathname}`,
		);

		// A's settings come from the shared database.
		const aSettings = await callTool(alice.caller, "get_company_settings", {});
		expect(aSettings?.isError).toBeUndefined();
		expect(aSettings?.structuredContent).toMatchObject({
			currency: "USD",
			fiscalYearStartMonth: 1,
			salesThreshold: 5000,
		});

		// B's settings come from the enterprise database, not from the decoy
		// org B row (GBP, month 12, threshold 111) sitting in the shared DB.
		const bSettings = await callTool(bob.caller, "get_company_settings", {});
		expect(bSettings?.isError).toBeUndefined();
		expect(bSettings?.structuredContent).toMatchObject({
			currency: "EUR",
			fiscalYearStartMonth: 7,
			salesThreshold: 750000,
		});

		// Prove it at the database level too.
		await withOwner(sharedUrl, async (client) => {
			const rows = await client.query(
				`SELECT org_id, currency, fiscal_year_start_month, sales_threshold::text AS sales_threshold
				 FROM public.company_settings WHERE org_id = ANY($1::text[]) ORDER BY org_id`,
				[[orgA, orgB]],
			);
			expect(rows.rows).toEqual(
				expect.arrayContaining([
					{
						org_id: orgA,
						currency: "USD",
						fiscal_year_start_month: 1,
						sales_threshold: "5000.00",
					},
					{
						org_id: orgB,
						currency: "GBP",
						fiscal_year_start_month: 12,
						sales_threshold: "111.00",
					},
				]),
			);
		});
		await withOwner(enterpriseUrl, async (client) => {
			const rows = await client.query(
				`SELECT org_id, currency, fiscal_year_start_month, sales_threshold::text AS sales_threshold
				 FROM public.company_settings ORDER BY org_id`,
			);
			expect(rows.rows).toEqual([
				{
					org_id: orgB,
					currency: "EUR",
					fiscal_year_start_month: 7,
					sales_threshold: "750000.00",
				},
			]);
		});
	});

	it("caches settings in KV under each company's own key and rejects a poisoned entry", async () => {
		await callTool(alice.caller, "get_company_settings", {});
		await callTool(bob.caller, "get_company_settings", {});

		const keyA = `org:${orgA}:settings`;
		const keyB = `org:${orgB}:settings`;
		expect(keyA).not.toBe(keyB);

		const cachedA = (await env.CACHE.get(keyA, "json")) as Record<string, unknown> | null;
		const cachedB = (await env.CACHE.get(keyB, "json")) as Record<string, unknown> | null;
		expect(cachedA).toMatchObject({
			orgId: orgA,
			currency: "USD",
			fiscalYearStartMonth: 1,
			salesThreshold: 5000,
		});
		expect(cachedB).toMatchObject({
			orgId: orgB,
			currency: "EUR",
			fiscalYearStartMonth: 7,
			salesThreshold: 750000,
		});
		expect(JSON.stringify(cachedA)).not.toContain(orgB);
		expect(JSON.stringify(cachedB)).not.toContain(orgA);

		// KV keys are scoped by the tenant helpers; no key from another company
		// can be reached through a company tool call.
		const listedKeys = await env.CACHE.list({ prefix: "org:" });
		const keyNames = listedKeys.keys.map((key) => key.name);
		expect(keyNames).toEqual(expect.arrayContaining([keyA, keyB]));
		for (const name of keyNames) {
			expect(name.startsWith("org:")).toBe(true);
		}

		// Poison A's key with B's valid-looking cached payload. A's next read
		// must refuse it because the payload carries the wrong orgId.
		await env.CACHE.put(
			keyA,
			JSON.stringify({
				orgId: orgB,
				currency: "EUR",
				fiscalYearStartMonth: 7,
				salesThreshold: 750000,
				updatedAt: null,
				updatedBy: null,
			}),
			{ expirationTtl: 300 },
		);
		const afterPoison = await callTool(alice.caller, "get_company_settings", {});
		expect(afterPoison?.isError).toBeUndefined();
		expect(afterPoison?.structuredContent).toMatchObject({
			currency: "USD",
			fiscalYearStartMonth: 1,
			salesThreshold: 5000,
			cached: false,
		});
		const repaired = (await env.CACHE.get(keyA, "json")) as Record<string, unknown> | null;
		expect(repaired?.orgId).toBe(orgA);
		expect(repaired?.currency).toBe("USD");
	});
});

describe("cross-tenant attempts through tools, resources and prompts", () => {
	it("advertises strict input schemas with no company or user input on any tool", async () => {
		const listed = await rpcWithToken(alice.caller, "tools/list", {});
		expect(listed.status).toBe(200);
		const tools = listed.body.result?.tools ?? [];
		expect(tools.length).toBeGreaterThanOrEqual(15);
		for (const tool of tools) {
			const schema = tool.inputSchema as
				| { properties?: Record<string, unknown>; additionalProperties?: boolean }
				| undefined;
			const properties = Object.keys(schema?.properties ?? {});
			for (const forbidden of FORBIDDEN_INPUT_NAMES) {
				expect(properties, `${tool.name} input must not include ${forbidden}`).not.toContain(
					forbidden,
				);
			}
			expect(schema?.additionalProperties, `${tool.name} must be a strict object`).toBe(false);
		}
	});

	it("rejects any extra argument naming another company or user on every tool", async () => {
		const noArgTools = [
			"describe_schema",
			"list_my_companies",
			"get_company_settings",
			"list_company_members",
		];
		const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [
			...noArgTools.map((name) => ({ name, args: {} })),
			{
				name: "answer_business_question",
				args: { question: "monthly_revenue" },
			},
			{ name: "compare_designs", args: { question: "monthly_revenue" } },
			{ name: "list_orders", args: {} },
			{ name: "get_sales_summary", args: { groupBy: "month" } },
			{
				name: "create_order",
				args: {
					customer_id: "cus_does_not_exist",
					items: [{ product_id: "prd_does_not_exist", quantity: 1 }],
				},
			},
			{ name: "update_company_settings", args: { currency: "USD" } },
			{
				name: "update_company_playbook",
				args: {
					salesTarget: 1000,
					productTerms: "Net 30",
					signoffSteps: "Manager approves",
				},
			},
			{ name: "invite_member", args: { email: `extra-${suffix}@example.com` } },
			{ name: "remove_member", args: { memberId: bobMemberId } },
			{ name: "search_sales_policy", args: { question: "Can I offer a discount?" } },
			{ name: "find_products", args: { need: "cloud storage" } },
			{
				name: "add_policy_document",
				args: { document_id: "extra-policy.md", content: "1. A rule." },
			},
		];
		expect(toolCalls.map((call) => call.name).sort()).toEqual(
			[
				"describe_schema",
				"answer_business_question",
				"compare_designs",
				"list_orders",
				"get_sales_summary",
				"create_order",
				"list_my_companies",
				"get_company_settings",
				"update_company_settings",
				"update_company_playbook",
				"list_company_members",
				"invite_member",
				"remove_member",
				"search_sales_policy",
				"find_products",
				"add_policy_document",
			].sort(),
		);

		for (const call of toolCalls) {
			for (const key of ["org_id", "orgId", "user_id", "userId", "company"]) {
				const hostileValue =
					key === "user_id" || key === "userId" ? bob.caller.userId : orgB;
				const result = await callTool(alice.caller, call.name, {
					...call.args,
					[key]: hostileValue,
				});
				expect(result?.isError, `${call.name} with ${key}`).toBe(true);
				const text = result?.content?.[0]?.text ?? "";
				expect(text, `${call.name} with ${key}`).toContain("Input validation error");
				expect(text, `${call.name} with ${key}`).toContain(key);
				expect(result?.structuredContent, `${call.name} with ${key}`).toBeUndefined();
			}
		}

		// Nested arguments are strict too.
		const nested = await callTool(alice.caller, "create_order", {
			customer_id: "cus_does_not_exist",
			items: [{ product_id: "prd_does_not_exist", quantity: 1, org_id: orgB }],
		});
		expect(nested?.isError).toBe(true);
		expect(nested?.content?.[0]?.text).toContain("Input validation error");

		// None of the refused calls reached a handler or changed anything.
		const bSettings = await callTool(bob.caller, "get_company_settings", {});
		expect(bSettings?.structuredContent).toMatchObject({
			currency: "EUR",
			fiscalYearStartMonth: 7,
			salesThreshold: 750000,
		});
		expect(await membershipId(orgB, bob.caller.userId)).toBe(bobMemberId);
		const invited = await env.AUTH_DB.prepare(
			"SELECT COUNT(*) AS count FROM invitation WHERE email = ?",
		)
			.bind(`extra-${suffix}@example.com`)
			.first<{ count: number }>();
		expect(invited?.count).toBe(0);
	});

	it("reads only company A's rows through every data tool", async () => {
		const aOrders = await listOrders(alice.caller);
		expect(aOrders).toHaveLength(23);
		const aIds = new Set(aOrders.map((order) => order.order_id));
		expect(aIds.has(B_ONLY_ORDER)).toBe(false);
		expect(aIds.has(SHARED_B_ORDER)).toBe(false);
		// A's copy of ORD-1001 is its own row, not B's modified one.
		expect(aOrders.find((order) => order.order_id === "ORD-1001")?.ordered_at).not.toBe(
			B_MODIFIED_ORDER_DATE,
		);

		// B sees enterprise-only data and never the shared-DB decoy labelled
		// with org B.
		const bOrders = await listOrders(bob.caller);
		const bIds = new Set(bOrders.map((order) => order.order_id));
		expect(bIds.has(B_ONLY_ORDER)).toBe(true);
		expect(bIds.has(SHARED_B_ORDER)).toBe(false);
		expect(bOrders.find((order) => order.order_id === "ORD-1001")?.ordered_at).toBe(
			B_MODIFIED_ORDER_DATE,
		);

		// B's cursor used by A still returns only A's rows.
		const bFirstPage = await callTool(bob.caller, "list_orders", { limit: 2 });
		const bCursor = bFirstPage?.structuredContent?.page as { nextCursor: string | null };
		expect(bCursor.nextCursor).toBeTruthy();
		const aUsingBCursor = await callTool(alice.caller, "list_orders", {
			limit: 50,
			cursor: bCursor.nextCursor,
		});
		expect(aUsingBCursor?.isError).toBeUndefined();
		const cursorOrders = (aUsingBCursor?.structuredContent?.orders ?? []) as ListedOrder[];
		for (const order of cursorOrders) {
			expect(aIds.has(order.order_id), `leaked order ${order.order_id}`).toBe(true);
		}
		expect((aUsingBCursor?.structuredContent?.summary as { matchingOrders: number }).matchingOrders).toBe(
			23,
		);

		// answer_business_question and get_sales_summary: A never sees B-only
		// products; B's unfiltered product summary reads the enterprise DB.
		const aProducts = await callTool(alice.caller, "get_sales_summary", {
			groupBy: "product",
			limit: 50,
		});
		const aProductNames = (
			(aProducts?.structuredContent?.rows ?? []) as Array<{ product: string }>
		).map((row) => row.product);
		expect(aProductNames).not.toContain("B Only Product");
		expect(aProductNames).not.toContain("Shared B Product");

		const bProducts = await callTool(bob.caller, "get_sales_summary", {
			groupBy: "product",
			limit: 50,
		});
		const bProductNames = (
			(bProducts?.structuredContent?.rows ?? []) as Array<{ product: string }>
		).map((row) => row.product);
		expect(bProductNames).toContain("B Only Product");
		expect(bProductNames).not.toContain("Shared B Product");

		const aMonthly = await callTool(alice.caller, "answer_business_question", {
			question: "monthly_revenue",
		});
		expect(aMonthly?.content?.[0]?.text ?? "").not.toContain("B Only");
		const aTopProducts = await callTool(alice.caller, "answer_business_question", {
			question: "top_products",
		});
		const aTopNames = (
			(aTopProducts?.structuredContent?.rows ?? []) as Array<{ product: string }>
		).map((row) => row.product);
		expect(aTopNames).not.toContain("B Only Product");

		// compare_designs: B's normalized monthly revenue includes its B-only
		// order; A's does not.
		const aCompare = await callTool(alice.caller, "compare_designs", {
			question: "monthly_revenue",
		});
		const bCompare = await callTool(bob.caller, "compare_designs", {
			question: "monthly_revenue",
		});
		const aNormalized = (aCompare?.structuredContent?.normalized ?? []) as Array<{
			month: string;
			revenue: string;
		}>;
		const bNormalized = (bCompare?.structuredContent?.normalized ?? []) as Array<{
			month: string;
			revenue: string;
		}>;
		const decemberA = Number(
			aNormalized.find((row) => row.month === "2025-12")?.revenue ?? "0",
		);
		const decemberB = Number(
			bNormalized.find((row) => row.month === "2025-12")?.revenue ?? "0",
		);
		expect(decemberB).toBeGreaterThan(decemberA);
		expect(JSON.stringify(aCompare?.structuredContent)).not.toContain(B_ONLY_ORDER);

		// describe_schema has no data rows; it carries no company ids or values.
		const schema = await callTool(alice.caller, "describe_schema", {});
		expect(schema?.structuredContent?.tables).toHaveLength(5);
		const schemaText = JSON.stringify(schema?.structuredContent);
		expect(schemaText).not.toContain(orgA);
		expect(schemaText).not.toContain(orgB);
		expect(schemaText).not.toContain(B_ONLY_ORDER);

		// create_order with another company's customer or product ids fails
		// with the same not-found message as any unknown id.
		const otherCustomer = await callTool(alice.caller, "create_order", {
			customer_id: B_ONLY_CUSTOMER,
			items: [{ product_id: aOrders[0]!.order_id, quantity: 1 }],
		});
		expect(otherCustomer?.isError).toBe(true);
		expect(otherCustomer?.content?.[0]?.text).toBe("Customer not found for this company.");

		const aOwnCustomer = aOrders[0]!.customer_id;
		const otherProduct = await callTool(alice.caller, "create_order", {
			customer_id: aOwnCustomer,
			items: [{ product_id: B_ONLY_PRODUCT, quantity: 1 }],
		});
		expect(otherProduct?.isError).toBe(true);
		expect(otherProduct?.content?.[0]?.text).toBe(
			"One or more products were not found for this company.",
		);
		expect(await listOrders(alice.caller)).toHaveLength(23);
	});

	it("keeps tenant-scoped resources and prompts inside the caller's company", async () => {
		const listedResources = await rpcWithToken(alice.caller, "resources/list", {});
		expect(
			(listedResources.body.result?.resources ?? []).map((resource) => resource.uri),
		).toContain("sales://company/settings");
		const listedTemplates = await rpcWithToken(alice.caller, "resources/templates/list", {});
		expect(
			(listedTemplates.body.result?.resourceTemplates ?? []).map(
				(template) => template.uriTemplate,
			),
		).toContain("sales://orders/{orderId}");

		const listedPrompts = await rpcWithToken(alice.caller, "prompts/list", {});
		const promptNames = (listedPrompts.body.result?.prompts ?? []).map(
			(prompt) => prompt.name,
		);
		expect(promptNames).toEqual(
			expect.arrayContaining(["company_overview", "order_review"]),
		);

		// Static resource: A gets A's settings, B gets B's settings.
		const aSettingsResponse = await rpcWithToken(alice.caller, "resources/read", {
			uri: "sales://company/settings",
		});
		expect(aSettingsResponse.body.error).toBeUndefined();
		const aSettings = resourceJson(aSettingsResponse.body.result);
		expect(aSettings).toMatchObject({
			orgId: orgA,
			currency: "USD",
			fiscalYearStartMonth: 1,
			salesThreshold: 5000,
		});
		const bSettingsResponse = await rpcWithToken(bob.caller, "resources/read", {
			uri: "sales://company/settings",
		});
		const bSettings = resourceJson(bSettingsResponse.body.result);
		expect(bSettings).toMatchObject({
			orgId: orgB,
			currency: "EUR",
			fiscalYearStartMonth: 7,
			salesThreshold: 750000,
		});

		// Guessed order URI: B's B-only order does not exist for A.
		const guessed = await rpcWithToken(alice.caller, "resources/read", {
			uri: `sales://orders/${B_ONLY_ORDER}`,
		});
		expect(guessed.body.result).toBeUndefined();
		expect(guessed.body.error?.message).toContain("Order not found for this company.");
		const guessedFromB = await rpcWithToken(bob.caller, "resources/read", {
			uri: `sales://orders/${SHARED_B_ORDER}`,
		});
		expect(guessedFromB.body.result).toBeUndefined();
		expect(guessedFromB.body.error?.message).toContain("Order not found for this company.");

		// The same order id returns each company's own row.
		const aOrderResponse = await rpcWithToken(alice.caller, "resources/read", {
			uri: "sales://orders/ORD-1001",
		});
		const aOrder = resourceJson(aOrderResponse.body.result) as {
			orgId: string;
			order: ListedOrder;
		};
		expect(aOrder.orgId).toBe(orgA);
		expect(aOrder.order.ordered_at).not.toBe(B_MODIFIED_ORDER_DATE);
		const bOrderResponse = await rpcWithToken(bob.caller, "resources/read", {
			uri: "sales://orders/ORD-1001",
		});
		const bOrder = resourceJson(bOrderResponse.body.result) as {
			orgId: string;
			order: ListedOrder;
		};
		expect(bOrder.orgId).toBe(orgB);
		expect(bOrder.order.ordered_at).toBe(B_MODIFIED_ORDER_DATE);

		// Prompt: B's order id is refused for A, through the same RLS query.
		const refusedPrompt = await rpcWithToken(alice.caller, "prompts/get", {
			name: "order_review",
			arguments: { orderId: B_ONLY_ORDER },
		});
		expect(refusedPrompt.body.result).toBeUndefined();
		expect(refusedPrompt.body.error?.message).toBe("Order not found for this company.");

		const aOrderPrompt = await rpcWithToken(alice.caller, "prompts/get", {
			name: "order_review",
			arguments: { orderId: "ORD-1001" },
		});
		const aPromptText = promptText(aOrderPrompt.body.result);
		expect(aPromptText).toContain(orgA);
		expect(aPromptText).toContain("ORD-1001");
		expect(aPromptText).not.toContain(B_MODIFIED_ORDER_DATE);
		const bOrderPrompt = await rpcWithToken(bob.caller, "prompts/get", {
			name: "order_review",
			arguments: { orderId: "ORD-1001" },
		});
		const bPromptText = promptText(bOrderPrompt.body.result);
		expect(bPromptText).toContain(orgB);
		expect(bPromptText).toContain(B_MODIFIED_ORDER_DATE);

		// Prompt arguments are strict: naming another company is rejected.
		const extraPromptArg = await rpcWithToken(alice.caller, "prompts/get", {
			name: "order_review",
			arguments: { orderId: "ORD-1001", org_id: orgB },
		});
		expect(extraPromptArg.body.result).toBeUndefined();
		expect(extraPromptArg.body.error?.message).toContain("Invalid arguments for prompt");

		const overviewA = await rpcWithToken(alice.caller, "prompts/get", {
			name: "company_overview",
			arguments: {},
		});
		const overviewAText = promptText(overviewA.body.result);
		expect(overviewAText).toContain(orgA);
		expect(overviewAText).toContain("Alice Admin's company");
		expect(overviewAText).toContain("currency USD");
		expect(overviewAText).toContain("sales threshold 5000");
		expect(overviewAText).toContain("Orders on record: 23");
		expect(overviewAText).not.toContain(orgB);
		expect(overviewAText).not.toContain("Bob Admin");
		expect(overviewAText).not.toContain("EUR");

		const overviewB = await rpcWithToken(bob.caller, "prompts/get", {
			name: "company_overview",
			arguments: {},
		});
		const overviewBText = promptText(overviewB.body.result);
		expect(overviewBText).toContain(orgB);
		expect(overviewBText).toContain("Bob Admin's company");
		expect(overviewBText).toContain("currency EUR");
		expect(overviewBText).toContain("sales threshold 750000");
		expect(overviewBText).toContain("Orders on record: 24");
		expect(overviewBText).not.toContain(orgA);
		expect(overviewBText).not.toContain("Alice Admin");
		expect(overviewBText).not.toContain("USD");

		const overviewExtra = await rpcWithToken(alice.caller, "prompts/get", {
			name: "company_overview",
			arguments: { org_id: orgB },
		});
		expect(overviewExtra.body.result).toBeUndefined();
		expect(overviewExtra.body.error?.message).toContain("Invalid arguments for prompt");
	});

	it("refuses cross-company member operations and leaves the other company intact", async () => {
		// A's admin names B's membership id.
		const crossRemove = await callTool(alice.caller, "remove_member", {
			memberId: bobMemberId,
		});
		expect(crossRemove?.isError).toBe(true);
		expect(crossRemove?.content?.[0]?.text).toBe("Member not found in this company.");
		expect(await membershipId(orgB, bob.caller.userId)).toBe(bobMemberId);

		// B's admin names A's membership id.
		const reverseRemove = await callTool(bob.caller, "remove_member", {
			memberId: aliceMemberId,
		});
		expect(reverseRemove?.isError).toBe(true);
		expect(reverseRemove?.content?.[0]?.text).toBe("Member not found in this company.");
		expect(await membershipId(orgA, alice.caller.userId)).toBe(aliceMemberId);

		// Member lists contain only the caller's own company.
		const aMembers = await callTool(alice.caller, "list_company_members", {});
		const aEmails = (
			(aMembers?.structuredContent?.members ?? []) as Array<{ email: string }>
		).map((member) => member.email);
		expect(aEmails).toContain(alice.user.email);
		expect(aEmails).not.toContain(bob.user.email);
		const bMembers = await callTool(bob.caller, "list_company_members", {});
		const bEmails = (
			(bMembers?.structuredContent?.members ?? []) as Array<{ email: string }>
		).map((member) => member.email);
		expect(bEmails).toContain(bob.user.email);
		expect(bEmails).not.toContain(alice.user.email);

		// A's admin cannot rename B's settings by smuggling a company id.
		const attempted = await callTool(alice.caller, "update_company_settings", {
			currency: "XXX",
			org_id: orgB,
		});
		expect(attempted?.isError).toBe(true);
		expect(attempted?.content?.[0]?.text).toContain("Input validation error");
		const bSettings = await callTool(bob.caller, "get_company_settings", {});
		expect(bSettings?.structuredContent).toMatchObject({ currency: "EUR" });
	});

	it("blocks a tool query with its WHERE clause removed through row-level security", async () => {
		const sharedConnection = tenantConnectionString({ databaseBinding: "HYPERDRIVE" });
		const enterpriseConnection = tenantConnectionString({
			databaseBinding: "HYPERDRIVE_ENTERPRISE",
		});
		const ordersWithoutWhere =
			"SELECT org_id, order_id FROM public.orders ORDER BY order_id";

		// The SQL has no tenant filter at all. A's connection must still see
		// only A's rows, never the org-B rows sitting in the same shared DB.
		expect(queryHasTenantFilter(ordersWithoutWhere)).toBe(false);
		const aRows = await runTenantTransaction(
			{ connectionString: sharedConnection, orgId: orgA },
			(client) => client.query(ordersWithoutWhere),
		);
		expect(aRows.rows.length).toBe(23);
		expect(new Set(aRows.rows.map((row) => row.org_id))).toEqual(new Set([orgA]));
		const aOrderIds = new Set(aRows.rows.map((row) => row.order_id as string));
		expect(aOrderIds.has(SHARED_B_ORDER)).toBe(false);
		expect(aOrderIds.has(B_ONLY_ORDER)).toBe(false);

		// Settings without a WHERE clause: only A's row comes back, not the
		// org-B decoy stored in the shared DB.
		const aSettingsRows = await runTenantTransaction(
			{ connectionString: sharedConnection, orgId: orgA },
			(client) =>
				client.query("SELECT org_id, currency, updated_by FROM public.company_settings"),
		);
		expect(aSettingsRows.rows).toHaveLength(1);
		expect(aSettingsRows.rows[0].org_id).toBe(orgA);
		expect(aSettingsRows.rows[0].currency).toBe("USD");

		// B through the enterprise connection sees only B's enterprise rows.
		const bRows = await runTenantTransaction(
			{ connectionString: enterpriseConnection, orgId: orgB },
			(client) => client.query(ordersWithoutWhere),
		);
		expect(new Set(bRows.rows.map((row) => row.org_id))).toEqual(new Set([orgB]));
		const bOrderIds = new Set(bRows.rows.map((row) => row.order_id as string));
		expect(bOrderIds.has(B_ONLY_ORDER)).toBe(true);
		expect(bOrderIds.has(SHARED_B_ORDER)).toBe(false);
		expect(bOrderIds.has("ORD-1001")).toBe(true);

		// A write with its WHERE removed or aimed at another company is refused.
		await expect(
			runTenantTransaction({ connectionString: sharedConnection, orgId: orgA }, (client) =>
				client.query(
					`INSERT INTO public.company_settings (org_id, currency, updated_by)
					 VALUES ($1, 'XXX', 'cross')`,
					[orgB],
				),
			),
		).rejects.toThrow(/row-level security/i);
		const updatedOther = await runTenantTransaction(
			{ connectionString: sharedConnection, orgId: orgA },
			(client) =>
				client.query(
					"UPDATE public.company_settings SET currency = 'XXX' WHERE org_id = $1",
					[orgB],
				),
		);
		expect(updatedOther.rowCount).toBe(0);
		const updatedOrders = await runTenantTransaction(
			{ connectionString: sharedConnection, orgId: orgA },
			(client) =>
				client.query("UPDATE public.orders SET ordered_at = ordered_at WHERE org_id = $1", [
					orgB,
				]),
		);
		expect(updatedOrders.rowCount).toBe(0);

		// A connection with no tenant setting at all fails closed.
		const bare = new Client({ connectionString: sharedConnection });
		bare.on("error", () => {});
		await bare.connect();
		try {
			const count = await bare.query("SELECT COUNT(*)::int AS count FROM public.orders");
			expect(count.rows[0].count).toBe(0);
			const settingsCount = await bare.query(
				"SELECT COUNT(*)::int AS count FROM public.company_settings",
			);
			expect(settingsCount.rows[0].count).toBe(0);
			await expect(
				bare.query(
					`INSERT INTO public.categories (org_id, category_id, name)
					 VALUES ($1, 'cat_no_tenant', 'No tenant')`,
					[orgA],
				),
			).rejects.toThrow(/row-level security/i);
		} finally {
			await bare.end().catch(() => {});
		}
	});
});

describe("company settings, roles and membership", () => {
	it("validates settings and clears A's cache without touching B's settings or DB", async () => {
		const warm = await callTool(alice.caller, "get_company_settings", {});
		expect(warm?.structuredContent?.cached).toBe(true);

		const updated = await callTool(alice.caller, "update_company_settings", {
			currency: "PKR",
			fiscalYearStartMonth: 7,
			salesThreshold: 250000.5,
		});
		expect(updated?.isError).toBeUndefined();
		expect(updated?.structuredContent).toMatchObject({
			currency: "PKR",
			fiscalYearStartMonth: 7,
			salesThreshold: 250000.5,
			cacheCleared: true,
		});
		// The cache was cleared, so the next read goes to Postgres.
		const after = await callTool(alice.caller, "get_company_settings", {});
		expect(after?.structuredContent).toMatchObject({
			currency: "PKR",
			fiscalYearStartMonth: 7,
			salesThreshold: 250000.5,
			cached: false,
		});

		const invalidInputs: Array<{ input: Record<string, unknown>; expected: RegExp }> = [
			{ input: {}, expected: /Provide at least one setting/i },
			{ input: { currency: "usd" }, expected: /three-letter uppercase/i },
			{ input: { currency: "EURO" }, expected: /three-letter uppercase/i },
			{ input: { fiscalYearStartMonth: 13 }, expected: /whole number from 1 to 12/i },
			{ input: { fiscalYearStartMonth: 0 }, expected: /whole number from 1 to 12/i },
			{ input: { salesThreshold: -1 }, expected: /non-negative/i },
			{ input: { salesThreshold: 1.234 }, expected: /two decimal places/i },
		];
		for (const { input, expected } of invalidInputs) {
			const result = await callTool(alice.caller, "update_company_settings", input);
			expect(result?.isError, JSON.stringify(input)).toBe(true);
			expect(result?.content?.[0]?.text ?? "").toMatch(expected);
		}

		// B's settings and both databases are untouched by A's updates.
		const bSettings = await callTool(bob.caller, "get_company_settings", {});
		expect(bSettings?.structuredContent).toMatchObject({
			currency: "EUR",
			fiscalYearStartMonth: 7,
			salesThreshold: 750000,
		});
		await withOwner(sharedUrl, async (client) => {
			const rows = await client.query(
				"SELECT org_id, currency FROM public.company_settings WHERE org_id = $1",
				[orgB],
			);
			expect(rows.rows).toEqual([{ org_id: orgB, currency: "GBP" }]);
		});
		await withOwner(enterpriseUrl, async (client) => {
			const rows = await client.query(
				"SELECT org_id, currency, sales_threshold::text AS sales_threshold FROM public.company_settings WHERE org_id = $1",
				[orgB],
			);
			expect(rows.rows).toEqual([
				{ org_id: orgB, currency: "EUR", sales_threshold: "750000.00" },
			]);
		});

		// Restore A's settings for the remaining tests.
		const restored = await callTool(alice.caller, "update_company_settings", {
			currency: "USD",
			fiscalYearStartMonth: 1,
			salesThreshold: 5000,
		});
		expect(restored?.isError).toBeUndefined();
		expect(restored?.structuredContent).toMatchObject({ currency: "USD" });
	});

	it("refuses every admin tool for a plain member with a clear 403-style error", async () => {
		const carol = await signUp(`carol-${suffix}@example.com`, "Carol Member");
		const carolMemberId = await addMembership(orgA, carol.userId, "member");
		expect(carolMemberId).toBeTruthy();
		const carolCaller = await callerForCompany(carol, orgA);

		// A member can still read A's data.
		expect(await listOrders(carolCaller)).toHaveLength(23);
		const memberSettings = await callTool(carolCaller, "get_company_settings", {});
		expect(memberSettings?.isError).toBeUndefined();
		expect(memberSettings?.structuredContent?.currency).toBe("USD");
		const memberCompanies = await callTool(carolCaller, "list_my_companies", {});
		const listed = memberCompanies?.structuredContent?.companies as Array<{
			orgId: string;
			role: string;
		}>;
		expect(listed).toContainEqual(
			expect.objectContaining({ orgId: orgA, role: "member" }),
		);

		const deniedCalls: Array<{ name: string; args: Record<string, unknown> }> = [
			{ name: "update_company_settings", args: { salesThreshold: 1 } },
			{
				name: "update_company_playbook",
				args: {
					salesTarget: 5000,
					productTerms: "Member terms",
					signoffSteps: "Member steps",
				},
			},
			{ name: "list_company_members", args: {} },
			{ name: "invite_member", args: { email: `carol-invite-${suffix}@example.com` } },
			{ name: "remove_member", args: { memberId: aliceMemberId } },
			{
				name: "add_policy_document",
				args: { document_id: "member-blocked.md", content: "1. Must not save." },
			},
		];
		for (const call of deniedCalls) {
			const result = await callTool(carolCaller, call.name, call.args);
			expect(result?.isError, call.name).toBe(true);
			expect(result?.content?.[0]?.text ?? "", call.name).toMatch(/^403 Forbidden:/);
			expect(result?.content?.[0]?.text ?? "", call.name).toContain("admins");
			expect(result?.structuredContent, call.name).toBeUndefined();
		}

		// Nothing changed: A's settings, A's members and invitations are intact.
		const settings = await callTool(alice.caller, "get_company_settings", {});
		expect(settings?.structuredContent).toMatchObject({
			currency: "USD",
			salesThreshold: 5000,
		});
		expect(await membershipId(orgA, alice.caller.userId)).toBe(aliceMemberId);
		const invite = await env.AUTH_DB.prepare(
			"SELECT COUNT(*) AS count FROM invitation WHERE email = ?",
		)
			.bind(`carol-invite-${suffix}@example.com`)
			.first<{ count: number }>();
		expect(invite?.count).toBe(0);
	});

	it("invites only by verified matching email and accepts on a signed-in server page", async () => {
		// Invalid email and invalid role never reach the handler.
		const badEmail = await callTool(alice.caller, "invite_member", {
			email: "not-an-email",
		});
		expect(badEmail?.isError).toBe(true);
		const badRole = await callTool(alice.caller, "invite_member", {
			email: `role-${suffix}@example.com`,
			role: "owner",
		});
		expect(badRole?.isError).toBe(true);

		// Existing members cannot be invited again.
		const existing = await callTool(alice.caller, "invite_member", {
			email: alice.user.email,
		});
		expect(existing?.isError).toBe(true);
		expect(existing?.content?.[0]?.text).toContain("already a member");

		const henry = await signUp(`henry-${suffix}@example.com`, "Henry Invitee");
		// Make sure the invitee starts unverified (no email was sent).
		await env.AUTH_DB.prepare("UPDATE user SET emailVerified = 0 WHERE id = ?")
			.bind(henry.userId)
			.run();
		const henryPersonalOrg = await env.AUTH_DB.prepare(
			"SELECT organizationId FROM member WHERE userId = ?",
		)
			.bind(henry.userId)
			.first<{ organizationId: string }>();
		expect(henryPersonalOrg?.organizationId).toBeTruthy();
		const henryPersonalCaller = await callerForCompany(
			henry,
			henryPersonalOrg!.organizationId,
		);
		expect(await listOrders(henryPersonalCaller)).toHaveLength(0);

		// Admin invites Henry. No email is sent; an accept link is returned.
		const invited = await callTool(alice.caller, "invite_member", {
			email: henry.email,
			role: "member",
		});
		expect(invited?.isError, JSON.stringify(invited)).toBeUndefined();
		const invitation = invited?.structuredContent as {
			invitationId: string;
			email: string;
			role: string;
			organizationId: string;
			expiresAt: string;
			acceptUrl: string;
			emailSent: boolean;
			note: string;
		};
		expect(invitation).toMatchObject({
			email: henry.email,
			role: "member",
			organizationId: orgA,
			emailSent: false,
		});
		expect(invitation.acceptUrl).toBe(
			`${BASE_URL}/accept-invitation?id=${encodeURIComponent(invitation.invitationId)}`,
		);
		expect(invitation.note).toContain("No email was sent");
		expect(invited?.content?.[0]?.text).toContain(invitation.acceptUrl);
		expect(Number.isNaN(Date.parse(invitation.expiresAt))).toBe(false);

		const stored = await env.AUTH_DB.prepare(
			"SELECT organizationId, email, role, inviterId, status FROM invitation WHERE id = ?",
		)
			.bind(invitation.invitationId)
			.first<{
				organizationId: string;
				email: string;
				role: string;
				inviterId: string;
				status: string;
			}>();
		expect(stored).toEqual({
			organizationId: orgA,
			email: henry.email.toLowerCase(),
			role: "member",
			inviterId: alice.caller.userId,
			status: "pending",
		});

		// A second invite while one is pending is refused.
		const duplicate = await callTool(alice.caller, "invite_member", {
			email: henry.email,
		});
		expect(duplicate?.isError).toBe(true);
		expect(duplicate?.content?.[0]?.text).toContain("pending invitation");

		const acceptPath = pathOf(invitation.acceptUrl);

		// Signed out: the accept page sends the visitor to sign in, then back.
		const signedOut = await new Browser().fetch(acceptPath, {
			headers: { accept: "text/html" },
		});
		expect(signedOut.status).toBe(303);
		expect(signedOut.headers.get("location")).toBe(
			`/sign-in?next=${encodeURIComponent(acceptPath)}`,
		);

		// Unverified email: refused on GET and POST.
		const unverifiedPage = await henry.browser.fetch(acceptPath, {
			headers: { accept: "text/html" },
		});
		expect(unverifiedPage.status).toBe(403);
		expect(await unverifiedPage.text()).toContain("not verified");
		const unverifiedPost = await henry.browser.postForm("/accept-invitation", {
			invitationId: invitation.invitationId,
		});
		expect(unverifiedPost.status).toBe(403);
		expect(await unverifiedPost.text()).toContain("not verified");
		const notYetMember = await env.AUTH_DB.prepare(
			"SELECT COUNT(*) AS count FROM member WHERE organizationId = ? AND userId = ?",
		)
			.bind(orgA, henry.userId)
			.first<{ count: number }>();
		expect(notYetMember?.count).toBe(0);

		// Operator marks Henry's email verified (this demo sends no email).
		await markEmailVerified(henry.userId);

		// A different signed-in user cannot accept Henry's invitation.
		const wrong = await signUp(`wrong-${suffix}@example.com`, "Wrong User");
		const wrongPage = await wrong.browser.fetch(acceptPath, {
			headers: { accept: "text/html" },
		});
		expect(wrongPage.status).toBe(403);
		expect(await wrongPage.text()).toContain("different email address");
		const wrongPost = await wrong.browser.postForm("/accept-invitation", {
			invitationId: invitation.invitationId,
		});
		expect(wrongPost.status).toBe(403);

		// A cross-site POST is refused and leaves the invitation pending.
		const crossSite = await henry.browser.postForm(
			"/accept-invitation",
			{ invitationId: invitation.invitationId },
			{ headers: { origin: "https://evil.example" } },
		);
		expect(crossSite.status).toBe(403);
		// An opaque Origin without a same-origin browser proof is refused too.
		const opaqueCrossSite = await henry.browser.postForm(
			"/accept-invitation",
			{ invitationId: invitation.invitationId },
			{ headers: { origin: "null", "sec-fetch-site": "cross-site" } },
		);
		expect(opaqueCrossSite.status).toBe(403);
		const stillPending = await env.AUTH_DB.prepare(
			"SELECT status FROM invitation WHERE id = ?",
		)
			.bind(invitation.invitationId)
			.first<{ status: string }>();
		expect(stillPending?.status).toBe("pending");

		// Missing and unknown invitations get clear errors.
		const missingId = await henry.browser.fetch("/accept-invitation", {
			headers: { accept: "text/html" },
		});
		expect(missingId.status).toBe(400);
		const unknown = await henry.browser.fetch("/accept-invitation?id=no-such-id", {
			headers: { accept: "text/html" },
		});
		expect(unknown.status).toBe(404);

		// Verified, matching, signed-in invitee sees the invitation page.
		const page = await henry.browser.fetch(acceptPath, {
			headers: { accept: "text/html" },
		});
		expect(page.status).toBe(200);
		expect(page.headers.get("referrer-policy")).toBe("same-origin");
		const pageHtml = await page.text();
		expect(pageHtml).toContain('<meta name="referrer" content="same-origin">');
		expect(pageHtml).toContain("Accept invitation");
		expect(pageHtml).toContain("Alice Admin");
		expect(pageHtml).toContain(">member<");

		// A same-origin browser POST whose Origin arrives opaque ("null") is
		// accepted only with Sec-Fetch-Site: same-origin (the fallback the guard
		// keeps for privacy modes that rewrite Origin on form submissions).
		const accepted = await henry.browser.postForm(
			"/accept-invitation",
			{ invitationId: invitation.invitationId },
			{ headers: { origin: "null", "sec-fetch-site": "same-origin" } },
		);
		expect(accepted.status).toBe(200);
		const acceptedHtml = await accepted.text();
		expect(acceptedHtml).toContain("You joined");
		expect(acceptedHtml).toContain("Alice Admin");

		const newMembership = await env.AUTH_DB.prepare(
			"SELECT role FROM member WHERE organizationId = ? AND userId = ?",
		)
			.bind(orgA, henry.userId)
			.first<{ role: string }>();
		expect(newMembership?.role).toBe("member");
		const usedInvitation = await env.AUTH_DB.prepare(
			"SELECT status FROM invitation WHERE id = ?",
		)
			.bind(invitation.invitationId)
			.first<{ status: string }>();
		expect(usedInvitation?.status).toBe("accepted");
		expect(await activeOrganizationId(henry.userId)).toBe(orgA);

		// Reusing the accepted invitation fails.
		const reused = await henry.browser.postForm("/accept-invitation", {
			invitationId: invitation.invitationId,
		});
		expect(reused.status).toBe(400);

		// After accepting, Henry's browser lists both companies with A active.
		const companiesPage = await henry.browser.fetch("/companies", {
			headers: { accept: "text/html" },
		});
		expect(companiesPage.status).toBe(200);
		const companiesHtml = await companiesPage.text();
		expect(companiesHtml).toContain("Alice Admin");
		expect(companiesHtml).toContain("Active in this browser session");

		// A new connection for Henry can work in A; his older token still
		// speaks only for his personal company.
		const henryInA = await callerForCompany(henry, orgA);
		expect(await listOrders(henryInA)).toHaveLength(23);
		const henryCompanies = await callTool(henryInA, "list_my_companies", {});
		const henryCompanyList = henryCompanies?.structuredContent?.companies as Array<{
			orgId: string;
			role: string;
			active: boolean;
		}>;
		expect(henryCompanyList).toContainEqual(
			expect.objectContaining({ orgId: orgA, role: "member", active: true }),
		);
		expect(henryCompanyList).toContainEqual(
			expect.objectContaining({
				orgId: henryPersonalOrg!.organizationId,
				role: "admin",
			}),
		);
		expect(await listOrders(henryPersonalCaller)).toHaveLength(0);

		// Inviting as admin works too: Ivy accepts and can use admin tools.
		const ivy = await signUp(`ivy-${suffix}@example.com`, "Ivy Admin");
		await markEmailVerified(ivy.userId);
		const adminInvite = await callTool(alice.caller, "invite_member", {
			email: ivy.email,
			role: "admin",
		});
		expect(adminInvite?.isError, JSON.stringify(adminInvite)).toBeUndefined();
		const adminInvitation = adminInvite?.structuredContent as {
			invitationId: string;
			acceptUrl: string;
			role: string;
		};
		expect(adminInvitation.role).toBe("admin");
		const ivyPage = await ivy.browser.fetch(pathOf(adminInvitation.acceptUrl), {
			headers: { accept: "text/html" },
		});
		expect(ivyPage.status).toBe(200);
		const ivyAccept = await ivy.browser.postForm("/accept-invitation", {
			invitationId: adminInvitation.invitationId,
		});
		expect(ivyAccept.status).toBe(200);
		const ivyCaller = await callerForCompany(ivy, orgA);
		const ivyMembers = await callTool(ivyCaller, "list_company_members", {});
		expect(ivyMembers?.isError).toBeUndefined();
		expect(ivyMembers?.structuredContent?.members).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ userId: ivy.userId, role: "admin" }),
			]),
		);
	});

	it("refuses switching to a company you do not belong to and leaves the session alone", async () => {
		const aliceBefore = await activeOrganizationId(alice.caller.userId);
		expect(aliceBefore).toBe(orgA);

		// Our signed-in company picker checks membership before calling auth.
		const refused = await alice.browser.postForm("/companies/switch", {
			organizationId: orgB,
		});
		expect(refused.status).toBe(403);
		expect(await refused.text()).toContain("not a member of that company");
		expect(await activeOrganizationId(alice.caller.userId)).toBe(orgA);

		// Missing id and cross-site form posts are refused too.
		const missing = await alice.browser.postForm("/companies/switch", {});
		expect(missing.status).toBe(400);
		const crossSite = await alice.browser.postForm(
			"/companies/switch",
			{ organizationId: orgA },
			{ headers: { origin: "https://evil.example" } },
		);
		expect(crossSite.status).toBe(403);
		expect(await activeOrganizationId(alice.caller.userId)).toBe(orgA);

		// Calling Better Auth's endpoint directly also refuses a non-member
		// company (Better Auth clears the active company when the check fails,
		// so it can never become B).
		const direct = await alice.browser.postJson(
			"/api/auth/organization/set-active",
			{ organizationId: orgB },
		);
		expect(direct.status).toBeGreaterThanOrEqual(400);
		expect(await activeOrganizationId(alice.caller.userId)).not.toBe(orgB);
		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
		)
			.bind(orgA, alice.caller.userId)
			.run();
		expect(await activeOrganizationId(alice.caller.userId)).toBe(orgA);

		// The picker lists only companies Alice belongs to.
		const page = await alice.browser.fetch("/companies", {
			headers: { accept: "text/html" },
		});
		expect(page.status).toBe(200);
		const pageHtml = await page.text();
		expect(pageHtml).toContain("Alice Admin");
		expect(pageHtml).not.toContain("Bob Admin");
		expect(pageHtml).not.toContain("EUR");

		const signedOut = await new Browser().fetch("/companies", {
			headers: { accept: "text/html" },
		});
		expect(signedOut.status).toBe(200);
		expect(await signedOut.text()).toContain("Sign in");

		// Even if the session's active company were tampered with in the
		// database, the token-issuing hook refuses to claim a non-member company.
		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
		)
			.bind(orgB, alice.caller.userId)
			.run();
		const tamperedTokens = await authorizeAndExchange({
			client: alice.client,
			user: alice.user,
			browser: alice.browser,
		});
		expect(tamperedTokens.claims.orgId).toBeUndefined();
		const tamperedRequest = await rpcWithToken(tamperedTokens.accessToken, "tools/list");
		expect(tamperedRequest.status).toBe(403);
		expect(tamperedRequest.body.error?.message).toContain("does not name a company");

		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
		)
			.bind(orgA, alice.caller.userId)
			.run();
		expect(await activeOrganizationId(alice.caller.userId)).toBe(orgA);
	});

	it("lets a user in two companies switch by reconnecting and keeps old tokens on their company", async () => {
		const frank = await signUp(`frank-${suffix}@example.com`, "Frank Both");
		const personal = await env.AUTH_DB.prepare(
			"SELECT organizationId FROM member WHERE userId = ?",
		)
			.bind(frank.userId)
			.first<{ organizationId: string }>();
		expect(personal?.organizationId).toBeTruthy();
		await addMembership(orgA, frank.userId, "member");
		await addMembership(orgB, frank.userId, "member");

		// First connection: Frank picks company A.
		const tokenA = await callerForCompany(frank, orgA);
		const ordersFromA = await listOrders(tokenA);
		expect(ordersFromA).toHaveLength(23);
		expect(ordersFromA.some((order) => order.order_id === B_ONLY_ORDER)).toBe(false);

		const picker = await frank.browser.fetch("/companies", {
			headers: { accept: "text/html" },
		});
		expect(picker.status).toBe(200);
		const pickerHtml = await picker.text();
		expect(pickerHtml).toContain("You belong to 3 companies");
		expect(pickerHtml).toContain("Alice Admin");
		expect(pickerHtml).toContain("Bob Admin");
		expect(pickerHtml).toContain("Frank Both");
		expect(pickerHtml).toContain("Tier: shared");
		expect(pickerHtml).toContain("Tier: enterprise");
		expect(pickerHtml).toContain("Active in this browser session");

		// Switch the browser session to company B (enterprise) ...
		const switched = await frank.browser.postForm("/companies/switch", {
			organizationId: orgB,
		});
		expect(switched.status).toBe(303);
		expect(switched.headers.get("location")).toBe("/companies?switched=1");
		expect(await activeOrganizationId(frank.userId)).toBe(orgB);
		const switchedPage = await frank.browser.fetch("/companies?switched=1", {
			headers: { accept: "text/html" },
		});
		expect(await switchedPage.text()).toContain("Reconnect your AI app");

		// ... and reconnect: the new token speaks for B and reads B's DB.
		const tokenB = await callerForCompany(frank, orgB);
		const ordersFromB = await listOrders(tokenB);
		expect(ordersFromB.some((order) => order.order_id === B_ONLY_ORDER)).toBe(true);
		expect(ordersFromB.some((order) => order.order_id === SHARED_B_ORDER)).toBe(false);
		const bCompanies = await callTool(tokenB, "list_my_companies", {});
		expect(bCompanies?.structuredContent?.activeOrgId).toBe(orgB);
		expect(bCompanies?.structuredContent?.count).toBe(3);
		const bList = bCompanies?.structuredContent?.companies as Array<{
			orgId: string;
			tier: string;
			active: boolean;
		}>;
		expect(bList.find((company) => company.active)?.tier).toBe("enterprise");

		// The old token still speaks only for A.
		const oldTokenAgain = await listOrders(tokenA);
		expect(oldTokenAgain).toHaveLength(23);
		expect(oldTokenAgain.some((order) => order.order_id === B_ONLY_ORDER)).toBe(false);

		// Switch back to A and reconnect again.
		const backToA = await frank.browser.postForm("/companies/switch", {
			organizationId: orgA,
		});
		expect(backToA.status).toBe(303);
		expect(await activeOrganizationId(frank.userId)).toBe(orgA);
		const tokenAAgain = await callerForCompany(frank, orgA);
		expect(tokenAAgain.token).not.toBe(tokenA.token);
		const ordersAgain = await listOrders(tokenAAgain);
		expect(ordersAgain).toHaveLength(23);
		expect(ordersAgain.some((order) => order.order_id === B_ONLY_ORDER)).toBe(false);

		// Frank still cannot switch to a company he does not belong to.
		const stranger = await signUp(`stranger-${suffix}@example.com`, "Stranger");
		const strangerOrg = await env.AUTH_DB.prepare(
			"SELECT organizationId FROM member WHERE userId = ?",
		)
			.bind(stranger.userId)
			.first<{ organizationId: string }>();
		const forbiddenSwitch = await frank.browser.postForm("/companies/switch", {
			organizationId: strangerOrg!.organizationId,
		});
		expect(forbiddenSwitch.status).toBe(403);
		expect(await activeOrganizationId(frank.userId)).toBe(orgA);
	});

	it("removes a member through the tool and refuses their next call", async () => {
		const erin = await signUp(`erin-${suffix}@example.com`, "Erin Removed");
		const erinMemberId = await addMembership(orgB, erin.userId, "member");
		const erinCaller = await callerForCompany(erin, orgB);

		// Before removal Erin works in B's enterprise data.
		const before = await listOrders(erinCaller);
		expect(before.some((order) => order.order_id === B_ONLY_ORDER)).toBe(true);
		const beforeSettings = await callTool(erinCaller, "get_company_settings", {});
		expect(beforeSettings?.structuredContent).toMatchObject({ currency: "EUR" });

		// The admin sees Erin's membership id and removes her by that id.
		const members = await callTool(bob.caller, "list_company_members", {});
		const memberRows = members?.structuredContent?.members as Array<{
			memberId: string;
			userId: string;
			email: string;
			role: string;
		}>;
		expect(memberRows).toContainEqual(
			expect.objectContaining({
				memberId: erinMemberId,
				userId: erin.userId,
				email: erin.email,
				role: "member",
			}),
		);
		const removed = await callTool(bob.caller, "remove_member", {
			memberId: erinMemberId,
		});
		expect(removed?.isError, JSON.stringify(removed)).toBeUndefined();
		expect(removed?.structuredContent).toMatchObject({
			removed: true,
			memberId: erinMemberId,
		});
		const gone = await env.AUTH_DB.prepare(
			"SELECT COUNT(*) AS count FROM member WHERE id = ?",
		)
			.bind(erinMemberId)
			.first<{ count: number }>();
		expect(gone?.count).toBe(0);

		// Every method with Erin's existing token is refused before any handler.
		for (const [method, params] of [
			["tools/list", {}],
			["tools/call", { name: "list_orders", arguments: {} }],
			["tools/call", { name: "get_company_settings", arguments: {} }],
			["resources/read", { uri: "sales://company/settings" }],
			["prompts/get", { name: "company_overview", arguments: {} }],
		] as Array<[string, Record<string, unknown>]>) {
			const response = await rpcWithToken(erinCaller, method, params);
			expect(response.status, method).toBe(403);
			expect(response.body.result, method).toBeUndefined();
			expect(response.body.error?.code, method).toBe(-32000);
			expect(response.body.error?.message, method).toContain(
				"not a member of this company",
			);
		}

		// Reconnecting also fails: the token hook will not claim a company she
		// no longer belongs to.
		const reconnected = await authorizeAndExchange({
			client: await createOAuthClient(erin.browser),
			user: erin,
			browser: erin.browser,
		});
		expect(reconnected.claims.orgId).toBeUndefined();
		const refused = await rpcWithToken(reconnected.accessToken, "tools/list");
		expect(refused.status).toBe(403);
		expect(refused.body.error?.message).toContain("does not name a company");

		// Removing the same member again fails cleanly, and admins cannot
		// remove themselves.
		const again = await callTool(bob.caller, "remove_member", {
			memberId: erinMemberId,
		});
		expect(again?.isError).toBe(true);
		expect(again?.content?.[0]?.text).toBe("Member not found in this company.");

		const self = await callTool(bob.caller, "remove_member", {
			memberId: bobMemberId,
		});
		expect(self?.isError).toBe(true);
		expect(self?.content?.[0]?.text).toContain("cannot remove yourself");
		expect(await membershipId(orgB, bob.caller.userId)).toBe(bobMemberId);
	});

	it("demotes an admin so their next call loses admin tools while reads still work", async () => {
		const dave = await signUp(`dave-${suffix}@example.com`, "Dave Admin");
		const daveMemberId = await addMembership(orgA, dave.userId, "admin");
		const daveCaller = await callerForCompany(dave, orgA);

		// As an admin, Dave can use admin tools.
		const before = await callTool(daveCaller, "update_company_settings", {
			currency: "USD",
			fiscalYearStartMonth: 1,
			salesThreshold: 5000,
		});
		expect(before?.isError, JSON.stringify(before)).toBeUndefined();
		const membersBefore = await callTool(daveCaller, "list_company_members", {});
		expect(membersBefore?.isError).toBeUndefined();

		// Demote in D1 only; the token he already holds is unchanged.
		await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE id = ?")
			.bind(daveMemberId)
			.run();

		// On the very next call, admin tools return a clear 403-style error.
		const deniedAdminCalls: Array<{ name: string; args: Record<string, unknown> }> = [
			{ name: "update_company_settings", args: { salesThreshold: 999 } },
			{ name: "list_company_members", args: {} },
			{ name: "invite_member", args: { email: `demoted-invite-${suffix}@example.com` } },
			{ name: "remove_member", args: { memberId: aliceMemberId } },
		];
		for (const call of deniedAdminCalls) {
			const result = await callTool(daveCaller, call.name, call.args);
			expect(result?.isError, call.name).toBe(true);
			expect(result?.content?.[0]?.text ?? "", call.name).toMatch(/^403 Forbidden:/);
			expect(result?.content?.[0]?.text ?? "", call.name).toContain("admins");
			expect(result?.structuredContent, call.name).toBeUndefined();
		}

		// Settings and membership were not changed by the refused calls.
		const settings = await callTool(daveCaller, "get_company_settings", {});
		expect(settings?.structuredContent).toMatchObject({
			currency: "USD",
			salesThreshold: 5000,
		});
		expect(await membershipId(orgA, alice.caller.userId)).toBe(aliceMemberId);
		const invite = await env.AUTH_DB.prepare(
			"SELECT COUNT(*) AS count FROM invitation WHERE email = ?",
		)
			.bind(`demoted-invite-${suffix}@example.com`)
			.first<{ count: number }>();
		expect(invite?.count).toBe(0);

		// Reads still work, and the role reported by list_my_companies is fresh.
		expect(await listOrders(daveCaller)).toHaveLength(23);
		const companies = await callTool(daveCaller, "list_my_companies", {});
		const rows = companies?.structuredContent?.companies as Array<{
			orgId: string;
			role: string;
		}>;
		expect(rows).toContainEqual(
			expect.objectContaining({ orgId: orgA, role: "member" }),
		);

		// Promoting back in D1 also applies on the next call with the same token.
		await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE id = ?")
			.bind(daveMemberId)
			.run();
		const promoted = await callTool(daveCaller, "update_company_settings", {
			salesThreshold: 5000,
		});
		expect(promoted?.isError).toBeUndefined();
		expect(promoted?.structuredContent).toMatchObject({ salesThreshold: 5000 });
	});
});

describe("dedicated database tier", () => {
	it("writes B's new order to the enterprise database only", async () => {
		const created = await callTool(bob.caller, "create_order", {
			customer_id: B_ONLY_CUSTOMER,
			ordered_at: "2026-02-02",
			items: [{ product_id: B_ONLY_PRODUCT, quantity: 2 }],
		});
		expect(created?.isError, JSON.stringify(created)).toBeUndefined();
		const order = created?.structuredContent?.order as {
			order_id: string;
			total: string;
		};
		expect(order.total).toBe("84.00");

		// The order exists in the dedicated enterprise DB for B ...
		await withOwner(enterpriseUrl, async (client) => {
			const row = await client.query(
				"SELECT org_id, total::text AS total FROM (SELECT o.org_id, SUM(oi.quantity * oi.unit_price) AS total FROM public.orders o JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id WHERE o.org_id = $1 AND o.order_id = $2 GROUP BY o.org_id) t",
				[orgB, order.order_id],
			);
			expect(row.rows).toEqual([{ org_id: orgB, total: "84.00" }]);
		});
		// ... and nowhere in the shared DB.
		await withOwner(sharedUrl, async (client) => {
			const row = await client.query(
				"SELECT COUNT(*)::int AS count FROM public.orders WHERE org_id = $1 AND order_id = $2",
				[orgB, order.order_id],
			);
			expect(row.rows[0].count).toBe(0);
		});

		// B's tools see the new order; A's shared data is unchanged.
		const bOrders = await listOrders(bob.caller);
		expect(bOrders.some((entry) => entry.order_id === order.order_id)).toBe(true);
		expect(await listOrders(alice.caller)).toHaveLength(23);

		// Guessing the new B order id as A fails, in a resource and a prompt.
		const guessed = await rpcWithToken(alice.caller, "resources/read", {
			uri: `sales://orders/${order.order_id}`,
		});
		expect(guessed.body.result).toBeUndefined();
		expect(guessed.body.error?.message).toContain("Order not found for this company.");
		const prompt = await rpcWithToken(alice.caller, "prompts/get", {
			name: "order_review",
			arguments: { orderId: order.order_id },
		});
		expect(prompt.body.result).toBeUndefined();
		expect(prompt.body.error?.message).toBe("Order not found for this company.");
	});
});
