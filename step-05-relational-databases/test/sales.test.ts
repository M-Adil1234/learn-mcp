import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { copyDemoCompany } from "../src/seed";
import { callTool, createCaller, rpcWithToken } from "./helpers";

const neon = env as unknown as { NEON_DATABASE_URL: string };

async function seedCompany(orgId: string) {
	const client = new Client({ connectionString: neon.NEON_DATABASE_URL });
	client.on("error", (error) => {
		console.error("Seed client error:", error.message);
	});
	await client.connect();
	try {
		return await copyDemoCompany(client, orgId);
	} finally {
		await client.end().catch(() => {});
	}
}

describe("sales tools", () => {
	it("advertises the three read-only sales tools and no SQL input", async () => {
		const caller = await createCaller();
		const listed = await rpcWithToken(caller.caller, "tools/list", {});
		expect(listed.status).toBe(200);
		const tools = (listed.body.result?.tools ?? []) as Array<{
			name: string;
			annotations?: { readOnlyHint?: boolean };
			inputSchema?: { properties?: Record<string, unknown> };
		}>;
		const names = tools.map((tool) => tool.name);
		expect(names).toEqual(
			expect.arrayContaining([
				"describe_schema",
				"answer_business_question",
				"compare_designs",
				"list_company_members",
			]),
		);
		expect(names).not.toContain("list_notes");
		expect(names).not.toContain("create_note");
		expect(names).not.toContain("delete_note");

		for (const name of [
			"describe_schema",
			"answer_business_question",
			"compare_designs",
		]) {
			const tool = tools.find((entry) => entry.name === name);
			expect(tool?.annotations?.readOnlyHint, name).toBe(true);
			const properties = tool?.inputSchema?.properties ?? {};
			expect(Object.keys(properties), name).not.toContain("sql");
			expect(Object.keys(properties), name).not.toContain("query");
		}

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
