import type { Client } from "pg";

export const DEMO_ORG_ID = "demo-company";

const TABLES_IN_DELETE_ORDER = [
	"staging.flat_sales",
	"public.order_items",
	"public.orders",
	"public.products",
	"public.categories",
	"public.customers",
];

/**
 * Copy the normalized sample data and the staging flat spreadsheet from the
 * demo company into another company (the signed-in learner's own org id).
 * Runs in one transaction and replaces any previous copy for that company.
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
		for (const table of TABLES_IN_DELETE_ORDER) {
			await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [targetOrgId]);
		}

		const counts: Record<string, number> = {};
		const copy = async (table: string, columns: string[]) => {
			const insertColumns = ["org_id", ...columns].join(", ");
			const selectColumns = columns.join(", ");
			const result = await client.query(
				`INSERT INTO ${table} (${insertColumns})
				 SELECT $1, ${selectColumns} FROM ${table} WHERE org_id = $2`,
				[targetOrgId, demoOrgId],
			);
			counts[table] = result.rowCount ?? 0;
		};

		await copy("public.customers", ["customer_id", "name", "email", "city"]);
		await copy("public.categories", ["category_id", "name"]);
		await copy("public.products", [
			"product_id",
			"name",
			"category_id",
			"unit_price",
		]);
		await copy("public.orders", ["order_id", "customer_id", "ordered_at"]);
		await copy("public.order_items", [
			"order_id",
			"product_id",
			"quantity",
			"unit_price",
		]);
		await copy("staging.flat_sales", [
			"order_id",
			"order_date",
			"customer_name",
			"customer_email",
			"customer_city",
			"product_name",
			"category_name",
			"quantity",
			"unit_price",
		]);

		await client.query("COMMIT");
		return counts;
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	}
}
