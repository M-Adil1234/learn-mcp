import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { copyDemoCompany } from "../src/seed";
import { callTool, createCaller, rpcWithToken } from "./helpers";

const neon = env as unknown as { NEON_DATABASE_URL: string };

async function seedCompany(orgId: string) {
	const client = new Client({ connectionString: neon.NEON_DATABASE_URL });
	client.on("error", () => {});
	await client.connect();
	try {
		return await copyDemoCompany(client, orgId);
	} finally {
		await client.end().catch(() => {});
	}
}

async function ownerQuery(sql: string, values: unknown[] = []) {
	const client = new Client({ connectionString: neon.NEON_DATABASE_URL });
	client.on("error", () => {});
	await client.connect();
	try {
		return await client.query(sql, values);
	} finally {
		await client.end().catch(() => {});
	}
}

type ListedOrder = {
	order_id: string;
	ordered_at: string;
	customer_id: string;
	customer_name: string;
	customer_email: string;
	total: string;
	units: number;
	items: Array<{
		product_id: string;
		product_name: string;
		quantity: number;
		unit_price: string;
		line_total: string;
	}>;
};

describe("sales tools", () => {
	it("advertises the read-only and write tools with safe annotations and no SQL or company input", async () => {
		const caller = await createCaller();
		const listed = await rpcWithToken(caller.caller, "tools/list", {});
		expect(listed.status).toBe(200);
		const tools = (listed.body.result?.tools ?? []) as Array<{
			name: string;
			description?: string;
			annotations?: {
				readOnlyHint?: boolean;
				destructiveHint?: boolean;
				idempotentHint?: boolean;
				openWorldHint?: boolean;
			};
			inputSchema?: {
				properties?: Record<string, unknown>;
				additionalProperties?: boolean;
			};
		}>;
		const names = tools.map((tool) => tool.name);
		expect(names).toHaveLength(17);
		expect(names).toEqual(
			expect.arrayContaining([
				"describe_schema",
				"answer_business_question",
				"compare_designs",
				"list_orders",
				"get_sales_summary",
				"create_order",
				"open_order_form",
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
			]),
		);
		expect(names).not.toContain("list_notes");
		expect(names).not.toContain("create_note");
		expect(names).not.toContain("delete_note");
		expect(names).not.toContain("switch_company");

		// Every tool is strict and none accepts a company or user id.
		for (const tool of tools) {
			expect(tool.inputSchema?.additionalProperties, tool.name).toBe(false);
			const properties = Object.keys(tool.inputSchema?.properties ?? {});
			for (const forbidden of [
				"sql",
				"query",
				"org_id",
				"orgId",
				"organizationId",
				"user_id",
				"userId",
				"company",
			]) {
				expect(properties, tool.name).not.toContain(forbidden);
			}
			expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
		}

		const readOnlyTools = [
			"describe_schema",
			"answer_business_question",
			"compare_designs",
			"list_orders",
			"get_sales_summary",
			"open_order_form",
			"list_my_companies",
			"get_company_settings",
			"list_company_members",
			"search_sales_policy",
			"find_products",
		];
		for (const name of readOnlyTools) {
			const tool = tools.find((entry) => entry.name === name);
			expect(tool?.annotations, name).toMatchObject({
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
			});
		}

		const create = tools.find((tool) => tool.name === "create_order");
		expect(create?.annotations).toMatchObject({
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
		});
		const createProperties = Object.keys(create?.inputSchema?.properties ?? {});
		expect(createProperties).toEqual(
			expect.arrayContaining(["customer_id", "items", "ordered_at"]),
		);

		expect(
			tools.find((tool) => tool.name === "update_company_settings")?.annotations,
		).toMatchObject({
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
		});
		const playbookTool = tools.find(
			(tool) => tool.name === "update_company_playbook",
		);
		expect(playbookTool?.annotations).toMatchObject({
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
		});
		expect(String(playbookTool?.description)).toMatch(/Admin-only/);
		expect(String(playbookTool?.description)).toMatch(/quoted data/i);
		expect(String(playbookTool?.description)).toMatch(/never accepts a company id/i);
		expect(Object.keys(playbookTool?.inputSchema?.properties ?? {})).toEqual([
			"salesTarget",
			"productTerms",
			"signoffSteps",
		]);
		expect(
			tools.find((tool) => tool.name === "invite_member")?.annotations,
		).toMatchObject({
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
		});
		expect(
			tools.find((tool) => tool.name === "remove_member")?.annotations,
		).toMatchObject({
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
		});
		expect(
			tools.find((tool) => tool.name === "add_policy_document")?.annotations,
		).toMatchObject({
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
		});
		const searchTool = tools.find((tool) => tool.name === "search_sales_policy");
		expect(String(searchTool?.description)).toMatch(/cite/i);
		const productsTool = tools.find((tool) => tool.name === "find_products");
		expect(String(productsTool?.description)).toMatch(/product/i);

		const answer = tools.find(
			(tool) => tool.name === "answer_business_question",
		);
		const question = answer?.inputSchema?.properties?.question as
			| { enum?: string[] }
			| undefined;
		expect(question?.enum).toHaveLength(10);
		expect(question?.enum).toContain("monthly_revenue");
		expect(question?.enum).toContain("top_products");
	});

	it("rejects extra company or user arguments on tools before any handler runs", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(alice.caller.orgId);

		for (const [tool, args] of [
			["list_orders", {}],
			["get_company_settings", {}],
			["list_my_companies", {}],
			["get_sales_summary", { groupBy: "month" }],
		] as Array<[string, Record<string, unknown>]>) {
			for (const [key, value] of [
				["org_id", bob.caller.orgId],
				["orgId", bob.caller.orgId],
				["user_id", bob.caller.userId],
				["userId", bob.caller.userId],
				["company", bob.caller.orgId],
			] as Array<[string, string]>) {
				const result = await callTool(alice.caller, tool, {
					...args,
					[key]: value,
				});
				expect(result?.isError, `${tool} with ${key}`).toBe(true);
				const text = result?.content?.[0]?.text ?? "";
				expect(text, `${tool} with ${key}`).toContain("Input validation error");
				expect(text, `${tool} with ${key}`).toContain(key);
				expect(result?.structuredContent, `${tool} with ${key}`).toBeUndefined();
			}
		}

		// A valid call still sees only the caller's own seeded company.
		const orders = await callTool(alice.caller, "list_orders", { limit: 50 });
		expect(orders?.isError).toBeUndefined();
		expect(
			(orders?.structuredContent as { summary: { matchingOrders: number } })
				.summary.matchingOrders,
		).toBe(23);
	});

	it("explains the schema and answers business questions for the caller's company only", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		const counts = await seedCompany(alice.caller.orgId);
		expect(counts["public.orders"]).toBe(23);

		const schema = await callTool(alice.caller, "describe_schema", {});
		expect(schema?.isError).toBeUndefined();
		expect(schema?.structuredContent?.tables).toHaveLength(5);
		expect(schema?.content?.[0]?.text).toContain("order_items");
		expect(schema?.content?.[0]?.text).toContain("org_id");

		const revenue = await callTool(alice.caller, "answer_business_question", {
			question: "monthly_revenue",
		});
		expect(revenue?.isError).toBeUndefined();
		expect(revenue?.structuredContent?.rowCount).toBe(12);
		expect(revenue?.structuredContent?.rows).toHaveLength(12);

		const top = await callTool(alice.caller, "answer_business_question", {
			question: "top_products",
		});
		const topRows = top?.structuredContent?.rows as Array<{
			product: string;
			revenue: string;
		}>;
		expect(topRows[0]).toMatchObject({
			product: "Enterprise Plan",
			revenue: "1996.00",
		});

		// Bob's company has no sales rows, even though the schema is shared.
		const bobRevenue = await callTool(bob.caller, "answer_business_question", {
			question: "monthly_revenue",
		});
		expect(bobRevenue?.isError).toBeUndefined();
		expect(bobRevenue?.structuredContent?.rowCount).toBe(0);
		expect(bobRevenue?.structuredContent?.rows).toEqual([]);

		const bobSchema = await callTool(bob.caller, "describe_schema", {});
		expect(bobSchema?.structuredContent?.tables).toHaveLength(5);
	});

	it("compares designs and reports anomalies for the caller's company", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(alice.caller.orgId);

		const compared = await callTool(alice.caller, "compare_designs", {
			question: "monthly_revenue",
		});
		expect(compared?.isError).toBeUndefined();
		expect(compared?.structuredContent?.differences).toHaveLength(3);
		expect(
			(compared?.structuredContent?.anomalies as { multiValueCells: unknown[] })
				.multiValueCells,
		).toHaveLength(3);
		expect(compared?.content?.[0]?.text).toContain("Update anomaly");
		expect(compared?.content?.[0]?.text).toContain("Delete anomaly");

		const bobCompared = await callTool(bob.caller, "compare_designs", {
			question: "monthly_revenue",
		});
		expect(bobCompared?.structuredContent?.flat).toEqual([]);
		expect(bobCompared?.structuredContent?.normalized).toEqual([]);
		expect(bobCompared?.structuredContent?.differences).toEqual([]);
	});

	it("rejects a question name that is not on the fixed list", async () => {
		const caller = await createCaller();
		const result = await callTool(caller.caller, "answer_business_question", {
			question: "raw_sql",
		});
		expect(result?.isError).toBe(true);
	});
});

describe("list_orders", () => {
	it("pages through every order with a cursor, no duplicates and a stable summary", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(alice.caller.orgId);

		const first = await callTool(alice.caller, "list_orders", {});
		expect(first?.isError).toBeUndefined();
		const page1 = first?.structuredContent as unknown as {
			orders: ListedOrder[];
			page: { limit: number; returned: number; hasMore: boolean; nextCursor: string | null };
			summary: { matchingOrders: number; matchingRevenue: string };
		};
		expect(page1.page).toMatchObject({
			limit: 10,
			returned: 10,
			hasMore: true,
		});
		expect(page1.page.nextCursor).toBeTruthy();
		expect(page1.summary.matchingOrders).toBe(23);
		expect(page1.summary.matchingRevenue).toBe("5453.00");
		expect(page1.orders[0].items.length).toBeGreaterThan(0);

		const second = await callTool(alice.caller, "list_orders", {
			cursor: page1.page.nextCursor,
		});
		const page2 = second?.structuredContent as unknown as typeof page1;
		expect(page2.page.returned).toBe(10);
		expect(page2.page.hasMore).toBe(true);
		expect(page2.summary).toEqual(page1.summary);

		const third = await callTool(alice.caller, "list_orders", {
			cursor: page2.page.nextCursor,
		});
		const page3 = third?.structuredContent as unknown as typeof page1;
		expect(page3.page.returned).toBe(3);
		expect(page3.page.hasMore).toBe(false);
		expect(page3.page.nextCursor).toBeNull();

		const all = [...page1.orders, ...page2.orders, ...page3.orders];
		expect(new Set(all.map((order) => order.order_id)).size).toBe(23);
		const dates = all.map((order) => order.ordered_at);
		expect([...dates].sort().reverse()).toEqual(dates);

		// Another company sees nothing, and its summary is zero.
		const bobPage = await callTool(bob.caller, "list_orders", {});
		expect(bobPage?.structuredContent).toMatchObject({
			orders: [],
			summary: { matchingOrders: 0, matchingRevenue: "0" },
			page: { returned: 0, hasMore: false, nextCursor: null },
		});
	});

	it("filters by date range, customer and product, and rejects a bad cursor", async () => {
		const alice = await createCaller();
		await seedCompany(alice.caller.orgId);

		const byCustomer = await callTool(alice.caller, "list_orders", {
			customer: "Ayesha",
			limit: 50,
		});
		const customerOrders = byCustomer?.structuredContent?.orders as ListedOrder[];
		expect(customerOrders.length).toBeGreaterThan(0);
		expect(customerOrders.every((order) => order.customer_name.includes("Ayesha"))).toBe(
			true,
		);

		const byProduct = await callTool(alice.caller, "list_orders", {
			product: "Enterprise Plan",
			limit: 50,
		});
		const productOrders = byProduct?.structuredContent?.orders as ListedOrder[];
		expect(productOrders.length).toBeGreaterThan(0);
		expect(
			productOrders.every((order) =>
				order.items.some((item) => item.product_name === "Enterprise Plan"),
			),
		).toBe(true);

		const byDate = await callTool(alice.caller, "list_orders", {
			from: "2025-12-01",
			to: "2025-12-31",
			limit: 50,
		});
		const dateOrders = byDate?.structuredContent?.orders as ListedOrder[];
		expect(dateOrders.length).toBeGreaterThan(0);
		expect(dateOrders.length).toBeLessThan(23);
		expect(
			dateOrders.every(
				(order) => order.ordered_at >= "2025-12-01" && order.ordered_at <= "2025-12-31",
			),
		).toBe(true);

		const badCursor = await callTool(alice.caller, "list_orders", {
			cursor: "not-a-real-cursor",
		});
		expect(badCursor?.isError).toBe(true);
		expect(badCursor?.content?.[0]?.text).toContain("cursor is invalid");

		const badRange = await callTool(alice.caller, "list_orders", {
			from: "2025-12-31",
			to: "2025-01-01",
		});
		expect(badRange?.isError).toBe(true);
		expect(badRange?.content?.[0]?.text).toContain("from must be on or before to");
	});
});

describe("get_sales_summary", () => {
	it("returns compact totals by month, product and customer, reusing reviewed queries", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(alice.caller.orgId);

		const months = await callTool(alice.caller, "get_sales_summary", {
			groupBy: "month",
		});
		expect(months?.isError).toBeUndefined();
		expect(months?.structuredContent).toMatchObject({
			groupBy: "month",
			rowCount: 12,
		});
		expect(months?.content?.[0]?.text).toContain("answer_business_question");

		const products = await callTool(alice.caller, "get_sales_summary", {
			groupBy: "product",
			limit: 3,
		});
		const productRows = products?.structuredContent?.rows as Array<{
			product: string;
			revenue: string;
		}>;
		expect(productRows).toHaveLength(3);
		expect(productRows[0]).toMatchObject({
			product: "Enterprise Plan",
			revenue: "1996.00",
		});

		const customers = await callTool(alice.caller, "get_sales_summary", {
			groupBy: "customer",
		});
		const customerRows = customers?.structuredContent?.rows as Array<{
			customer_id: string;
			customer: string;
			revenue: string;
		}>;
		expect(customerRows[0]).toMatchObject({
			customer: "Ayesha Khan",
			revenue: "1404.00",
		});
		expect(customerRows[0].customer_id).toBeTruthy();

		// A date range uses the filtered query instead of the reviewed one.
		const ranged = await callTool(alice.caller, "get_sales_summary", {
			groupBy: "month",
			from: "2025-10-01",
			to: "2025-12-31",
		});
		expect(ranged?.structuredContent).toMatchObject({
			groupBy: "month",
			rowCount: 3,
			filters: { from: "2025-10-01", to: "2025-12-31" },
		});
		expect(ranged?.content?.[0]?.text).toContain("date range");

		const bobSummary = await callTool(bob.caller, "get_sales_summary", {
			groupBy: "month",
		});
		expect(bobSummary?.structuredContent).toMatchObject({ rows: [], rowCount: 0 });

		const badGroup = await callTool(alice.caller, "get_sales_summary", {
			groupBy: "company",
		});
		expect(badGroup?.isError).toBe(true);
	});
});

describe("create_order", () => {
	it("validates, writes the order and items in one transaction and copies the sale price", async () => {
		const alice = await createCaller();
		await seedCompany(alice.caller.orgId);

		const firstPage = await callTool(alice.caller, "list_orders", { limit: 1 });
		const sample = (
			firstPage?.structuredContent?.orders as ListedOrder[]
		)[0];
		expect(sample).toBeTruthy();
		const customerId = sample.customer_id;
		const product = sample.items[0];

		const created = await callTool(alice.caller, "create_order", {
			customer_id: customerId,
			ordered_at: "2026-01-15",
			items: [{ product_id: product.product_id, quantity: 2 }],
		});
		expect(created?.isError).toBeUndefined();
		const order = created?.structuredContent?.order as {
			order_id: string;
			customer_id: string;
			customer_name: string;
			ordered_at: string;
			total: string;
			items: Array<{
				product_id: string;
				quantity: number;
				unit_price: string;
				line_total: string;
			}>;
		};
		expect(order.customer_id).toBe(customerId);
		expect(order.ordered_at).toBe("2026-01-15");
		expect(order.items).toHaveLength(1);
		expect(order.items[0]).toMatchObject({
			product_id: product.product_id,
			quantity: 2,
			unit_price: product.unit_price,
		});
		const expectedTotal = (Number(product.unit_price) * 2).toFixed(2);
		expect(order.total).toBe(expectedTotal);
		expect(created?.content?.[0]?.text).toContain(order.order_id);

		// The new order shows up in list_orders and in the filtered summary.
		const january = await callTool(alice.caller, "list_orders", {
			from: "2026-01-01",
			to: "2026-01-31",
		});
		const januaryContent = january?.structuredContent as unknown as {
			orders: ListedOrder[];
			summary: { matchingOrders: number; matchingRevenue: string };
		};
		expect(januaryContent.orders.map((entry) => entry.order_id)).toContain(
			order.order_id,
		);
		expect(januaryContent.summary.matchingOrders).toBe(1);
		expect(januaryContent.summary.matchingRevenue).toBe(expectedTotal);

		// A later catalog price change never rewrites the saved order line.
		await ownerQuery(
			"UPDATE public.products SET unit_price = $1 WHERE org_id = $2 AND product_id = $3",
			["999.00", alice.caller.orgId, product.product_id],
		);
		const reread = await callTool(alice.caller, "list_orders", {
			from: "2026-01-01",
			to: "2026-01-31",
		});
		const saved = (
			reread?.structuredContent?.orders as ListedOrder[]
		).find((entry) => entry.order_id === order.order_id);
		expect(saved?.items[0].unit_price).toBe(product.unit_price);
		expect(saved?.total).toBe(expectedTotal);
	});

	it("returns clear recoverable errors and identical not-found errors across companies", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(alice.caller.orgId);

		const firstPage = await callTool(alice.caller, "list_orders", { limit: 1 });
		const sample = (
			firstPage?.structuredContent?.orders as ListedOrder[]
		)[0];

		// Give Alice a product only she owns and Bob a customer of his own so the
		// product check can be reached for Bob with another company's product id.
		const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		const aliceOnlyProduct = `prd_alice_${suffix}`;
		await ownerQuery(
			`INSERT INTO public.products (org_id, product_id, name, unit_price, category_id)
			 SELECT $1, $2, $3, 1.00, category_id FROM public.categories WHERE org_id = $1 LIMIT 1`,
			[alice.caller.orgId, aliceOnlyProduct, `Alice only ${suffix}`],
		);
		const bobCustomer = `cus_bob_${suffix}`;
		await ownerQuery(
			`INSERT INTO public.customers (org_id, customer_id, name, email, city)
			 VALUES ($1, $2, $3, $4, $5)`,
			[bob.caller.orgId, bobCustomer, "Bob Customer", `bob_${suffix}@example.com`, "Lahore"],
		);

		const missingCustomer = await callTool(alice.caller, "create_order", {
			customer_id: "cus_does_not_exist",
			items: [{ product_id: sample.items[0].product_id, quantity: 1 }],
		});
		expect(missingCustomer?.isError).toBe(true);
		expect(missingCustomer?.content?.[0]?.text).toBe(
			"Customer not found for this company.",
		);

		// Bob supplies Alice's real customer id: the message is identical.
		const otherCompanyCustomer = await callTool(bob.caller, "create_order", {
			customer_id: sample.customer_id,
			items: [{ product_id: aliceOnlyProduct, quantity: 1 }],
		});
		expect(otherCompanyCustomer?.isError).toBe(true);
		expect(otherCompanyCustomer?.content?.[0]?.text).toBe(
			missingCustomer?.content?.[0]?.text,
		);

		const missingProduct = await callTool(alice.caller, "create_order", {
			customer_id: sample.customer_id,
			items: [{ product_id: "prd_does_not_exist", quantity: 1 }],
		});
		expect(missingProduct?.isError).toBe(true);
		expect(missingProduct?.content?.[0]?.text).toBe(
			"One or more products were not found for this company.",
		);

		// Bob uses his own customer but Alice's product id: same product error.
		const otherCompanyProduct = await callTool(bob.caller, "create_order", {
			customer_id: bobCustomer,
			items: [{ product_id: aliceOnlyProduct, quantity: 1 }],
		});
		expect(otherCompanyProduct?.isError).toBe(true);
		expect(otherCompanyProduct?.content?.[0]?.text).toBe(
			missingProduct?.content?.[0]?.text,
		);

		const badQuantity = await callTool(alice.caller, "create_order", {
			customer_id: sample.customer_id,
			items: [{ product_id: sample.items[0].product_id, quantity: 0 }],
		});
		expect(badQuantity?.isError).toBe(true);

		const emptyItems = await callTool(alice.caller, "create_order", {
			customer_id: sample.customer_id,
			items: [],
		});
		expect(emptyItems?.isError).toBe(true);

		const duplicateProduct = await callTool(alice.caller, "create_order", {
			customer_id: sample.customer_id,
			items: [
				{ product_id: sample.items[0].product_id, quantity: 1 },
				{ product_id: sample.items[0].product_id, quantity: 2 },
			],
		});
		expect(duplicateProduct?.isError).toBe(true);
		expect(duplicateProduct?.content?.[0]?.text).toContain("only once");

		// None of the failed attempts wrote an order for either company.
		const aliceOrders = await callTool(alice.caller, "list_orders", { limit: 50 });
		expect(
			(aliceOrders?.structuredContent as { summary: { matchingOrders: number } })
				.summary.matchingOrders,
		).toBe(23);
		const bobOrders = await callTool(bob.caller, "list_orders", { limit: 50 });
		expect(bobOrders?.structuredContent).toMatchObject({
			orders: [],
			summary: { matchingOrders: 0 },
		});
	});
});
