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

const WIDGETS = [
	{
		tool: "list_orders",
		uri: "ui://stockroom/orders-table.html",
		markup: "Orders",
	},
	{
		tool: "get_sales_summary",
		uri: "ui://stockroom/sales-chart.html",
		markup: "Sales by",
	},
	{
		tool: "create_order",
		uri: "ui://stockroom/order-form.html",
		markup: "New order",
	},
	{
		tool: "open_order_form",
		uri: "ui://stockroom/order-form.html",
		markup: "Choose a customer",
	},
];

describe("MCP Apps widgets", () => {
	it("links the sales tools to their UI resources through standard _meta.ui.resourceUri", async () => {
		const caller = await createCaller();
		const listed = await rpcWithToken(caller.caller, "tools/list", {});
		expect(listed.status).toBe(200);
		const tools = (listed.body.result?.tools ?? []) as Array<{
			name: string;
			_meta?: {
				ui?: { resourceUri?: string; visibility?: string[] };
				"ui/resourceUri"?: string;
			};
		}>;
		for (const widget of WIDGETS) {
			const tool = tools.find((entry) => entry.name === widget.tool);
			expect(tool, widget.tool).toBeTruthy();
			expect(tool?._meta?.ui?.resourceUri, widget.tool).toBe(widget.uri);
			expect(tool?._meta?.["ui/resourceUri"], widget.tool).toBe(widget.uri);
		}
	});

	it("lists and serves each self-contained widget as a standard MCP Apps UI resource", async () => {
		const caller = await createCaller();
		const listed = await rpcWithToken(caller.caller, "resources/list", {});
		expect(listed.status).toBe(200);
		const resources = (listed.body.result?.resources ?? []) as Array<{
			uri: string;
			name: string;
			mimeType?: string;
			title?: string;
		}>;
		for (const widget of WIDGETS) {
			const resource = resources.find((entry) => entry.uri === widget.uri);
			expect(resource, widget.uri).toBeTruthy();
			expect(resource?.mimeType, widget.uri).toBe("text/html;profile=mcp-app");

			const read = await rpcWithToken(caller.caller, "resources/read", {
				uri: widget.uri,
			});
			expect(read.status, widget.uri).toBe(200);
			const contents = (read.body.result?.contents ?? []) as Array<{
				uri: string;
				mimeType?: string;
				text?: string;
			}>;
			expect(contents[0]?.uri, widget.uri).toBe(widget.uri);
			expect(contents[0]?.mimeType, widget.uri).toBe("text/html;profile=mcp-app");
			const html = contents[0]?.text ?? "";
			expect(html, widget.uri).toContain("<!doctype html>");
			expect(html, widget.uri).toContain("globalThis.ExtApps");
			expect(html, widget.uri).toContain(widget.markup);
			expect(html, widget.uri).not.toContain("https://esm.sh");
			expect(html.length, widget.uri).toBeLessThan(1_000_000);
		}

		// Static UI resources never contain one company's business data.
		const settingsRead = await rpcWithToken(caller.caller, "resources/read", {
			uri: "ui://stockroom/orders-table.html",
		});
		const ordersHtml = String(
			((settingsRead.body.result?.contents ?? []) as Array<{ text?: string }>)[0]
				?.text ?? "",
		);
		expect(ordersHtml).not.toContain(caller.caller.orgId);
	});

	it("keeps order form options and widget tool calls scoped to the caller's company", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(alice.caller.orgId);

		const aliceOptions = await callTool(alice.caller, "open_order_form", {});
		const aliceData = aliceOptions?.structuredContent as {
			customers?: Array<{ customer_id: string; name: string; email: string }>;
			products?: Array<{ product_id: string; name: string; unit_price: string }>;
		};
		expect(aliceData.customers?.length).toBeGreaterThan(0);
		expect(aliceData.products?.length).toBeGreaterThan(0);
		expect(aliceData.customers?.[0]?.email).toBeTruthy();
		expect(aliceData.products?.[0]?.unit_price).toMatch(/^\d+\.\d{2}$/);

		// A fresh company with no data sees an empty form, never another company's rows.
		const bobOptions = await callTool(bob.caller, "open_order_form", {});
		const bobData = bobOptions?.structuredContent as {
			customers?: unknown[];
			products?: unknown[];
		};
		expect(bobData.customers).toEqual([]);
		expect(bobData.products).toEqual([]);

		// Extra company arguments are rejected before a handler runs.
		const withCompany = await callTool(alice.caller, "open_order_form", {
			org_id: bob.caller.orgId,
		});
		expect(withCompany?.isError).toBe(true);

		// The widget's submit path calls create_order with the same token and
		// customer/product ids; the server re-checks the company on that call.
		const customer = aliceData.customers![0]!;
		const product = aliceData.products![0]!;
		const bobSubmit = await callTool(bob.caller, "create_order", {
			customer_id: customer.customer_id,
			items: [{ product_id: product.product_id, quantity: 1 }],
		});
		expect(bobSubmit?.isError).toBe(true);

		const created = await callTool(alice.caller, "create_order", {
			customer_id: customer.customer_id,
			items: [{ product_id: product.product_id, quantity: 2 }],
		});
		expect(created?.isError).toBeFalsy();
		const order = (
			created?.structuredContent as { order?: { order_id: string; items: unknown[] } }
		)?.order;
		expect(order?.order_id).toBeTruthy();
		expect(order?.items).toHaveLength(1);

		const listed = await callTool(alice.caller, "list_orders", {
			customer: customer.customer_id,
		});
		const listedOrders = (
			listed?.structuredContent as { orders?: Array<{ order_id: string }> }
		)?.orders;
		expect(listedOrders?.some((entry) => entry.order_id === order?.order_id)).toBe(true);

		// Bob's widget call never creates or lists Alice's order.
		const bobOrders = await callTool(bob.caller, "list_orders", {});
		const bobOrderIds = (
			bobOrders?.structuredContent as { orders?: Array<{ order_id: string }> }
		)?.orders?.map((entry) => entry.order_id);
		expect(bobOrderIds).not.toContain(order?.order_id);
	});
});
