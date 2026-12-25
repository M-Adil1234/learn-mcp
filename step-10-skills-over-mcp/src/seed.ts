import type { Client } from "pg";

export const DEMO_ORG_ID = "demo-company";

type SeedTable = {
	name: string;
	columns: string[];
};

// Parent tables first so inserts satisfy foreign keys; deletes run in reverse.
const SEED_TABLES: SeedTable[] = [
	{
		name: "public.customers",
		columns: ["customer_id", "name", "email", "city"],
	},
	{ name: "public.categories", columns: ["category_id", "name"] },
	{
		name: "public.products",
		columns: ["product_id", "name", "category_id", "unit_price", "description"],
	},
	{
		name: "public.orders",
		columns: ["order_id", "customer_id", "ordered_at"],
	},
	{
		name: "public.order_items",
		columns: ["order_id", "product_id", "quantity", "unit_price"],
	},
	{
		name: "staging.flat_sales",
		columns: [
			"order_id",
			"order_date",
			"customer_name",
			"customer_email",
			"customer_city",
			"product_name",
			"category_name",
			"quantity",
			"unit_price",
		],
	},
	{
		name: "staging.sales_1nf",
		columns: [
			"order_id",
			"order_date",
			"customer_name",
			"customer_email",
			"customer_city",
			"product_name",
			"category_name",
			"quantity",
			"unit_price",
		],
	},
];

/**
 * Copy the normalized sample data and the staging spreadsheets from the demo
 * company into another company (the signed-in learner's own org id).
 *
 * Runs in one transaction. Because row-level security is forced on every
 * business table, the transaction switches the company with set_config before
 * reading the demo rows and again before deleting/inserting the target rows.
 * That way the seed works as the connector role too, not only as an owner
 * that happens to have BYPASSRLS.
 */
export async function copyDemoCompany(
	client: Client,
	targetOrgId: string,
	demoOrgId = DEMO_ORG_ID,
): Promise<Record<string, number>> {
	if (!targetOrgId) throw new Error("A target company org id is required.");
	if (targetOrgId === demoOrgId) {
		throw new Error("Choose your own company org id, not the demo company.");
	}

	await client.query("BEGIN");
	try {
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [
			demoOrgId,
		]);
		const sourceRows = new Map<string, Array<Record<string, unknown>>>();
		for (const table of SEED_TABLES) {
			const result = await client.query(
				`SELECT ${table.columns.join(", ")} FROM ${table.name} WHERE org_id = $1`,
				[demoOrgId],
			);
			sourceRows.set(table.name, result.rows as Array<Record<string, unknown>>);
		}

		await client.query("SELECT set_config('app.tenant_id', $1, true)", [
			targetOrgId,
		]);
		for (const table of [...SEED_TABLES].reverse()) {
			await client.query(`DELETE FROM ${table.name} WHERE org_id = $1`, [
				targetOrgId,
			]);
		}

		const counts: Record<string, number> = {};
		const MAX_PARAMS = 500;
		for (const table of SEED_TABLES) {
			const rows = sourceRows.get(table.name) ?? [];
			const insertColumns = ["org_id", ...table.columns];
			// Insert in batches so seeding is a few round trips, not one per row.
			const rowsPerBatch = Math.max(1, Math.floor(MAX_PARAMS / insertColumns.length));
			for (let start = 0; start < rows.length; start += rowsPerBatch) {
				const batch = rows.slice(start, start + rowsPerBatch);
				const values: unknown[] = [];
				const placeholders: string[] = [];
				for (const row of batch) {
					const offset = values.length;
					placeholders.push(
						`(${insertColumns.map((_, index) => `$${offset + index + 1}`).join(", ")})`,
					);
					values.push(
						targetOrgId,
						...table.columns.map((column) => row[column]),
					);
				}
				await client.query(
					`INSERT INTO ${table.name} (${insertColumns.join(", ")}) VALUES ${placeholders.join(", ")}`,
					values,
				);
			}
			counts[table.name] = rows.length;
		}

		await client.query("COMMIT");
		return counts;
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	}
}
