import { Client } from "pg";

const production = process.argv.includes("--production");
const enterprise = process.argv.includes("--enterprise");
try {
	process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
} catch {
	// No .dev.vars; rely on the environment.
}

const targetOrgId = process.argv
	.slice(2)
	.find((arg) => !arg.startsWith("--"));
if (!targetOrgId) {
	console.error(
		"Usage: npm run seed -- <your-company-org-id> [--enterprise]  (or: npm run seed:prod -- <your-company-org-id> [--enterprise])",
	);
	process.exit(1);
}
// Seed the company into the database its tenant tier uses: the shared database
// by default, or the dedicated enterprise database with --enterprise.
const connectionEnv = enterprise
	? production
		? "NEON_PRODUCTION_ENTERPRISE_DATABASE_URL"
		: "NEON_ENTERPRISE_DATABASE_URL"
	: production
		? "NEON_PRODUCTION_DATABASE_URL"
		: "NEON_DATABASE_URL";
const connectionString = process.env[connectionEnv];
if (!connectionString) {
	console.error(
		`${connectionEnv} is required. Add it to step-08-semantic-search-pgvector/.dev.vars (see .dev.vars.example) or set it in the environment.`,
	);
	process.exit(1);
}

const demoOrgId = "demo-company";
if (targetOrgId === demoOrgId) {
	console.error("Choose your own company org id, not the demo company.");
	process.exit(1);
}

const seedTables = [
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

const client = new Client({ connectionString });
client.on("error", () => {
	console.error("Neon client error");
});
await client.connect();
try {
	await client.query("BEGIN");
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [demoOrgId]);
	const sourceRows = new Map();
	for (const table of seedTables) {
		const result = await client.query(
			`SELECT ${table.columns.join(", ")} FROM ${table.name} WHERE org_id = $1`,
			[demoOrgId],
		);
		sourceRows.set(table.name, result.rows);
	}

	await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
	for (const table of [...seedTables].reverse()) {
		await client.query(`DELETE FROM ${table.name} WHERE org_id = $1`, [targetOrgId]);
	}

	const counts = {};
	const MAX_PARAMS = 500;
	for (const table of seedTables) {
		const rows = sourceRows.get(table.name) ?? [];
		const insertColumns = ["org_id", ...table.columns];
		const rowsPerBatch = Math.max(1, Math.floor(MAX_PARAMS / insertColumns.length));
		for (let start = 0; start < rows.length; start += rowsPerBatch) {
			const batch = rows.slice(start, start + rowsPerBatch);
			const values = [];
			const placeholders = [];
			for (const row of batch) {
				const offset = values.length;
				placeholders.push(
					`(${insertColumns.map((_, index) => `$${offset + index + 1}`).join(", ")})`,
				);
				values.push(targetOrgId, ...table.columns.map((column) => row[column]));
			}
			await client.query(
				`INSERT INTO ${table.name} (${insertColumns.join(", ")}) VALUES ${placeholders.join(", ")}`,
				values,
			);
		}
		counts[table.name] = rows.length;
	}
	await client.query("COMMIT");
	console.log("Seed complete for company", targetOrgId);
	for (const [table, count] of Object.entries(counts)) {
		console.log(`  ${table}: ${count} rows`);
	}
} catch (error) {
	await client.query("ROLLBACK").catch(() => {});
	console.error("Seed failed:", error instanceof Error ? error.name : "Error");
	process.exitCode = 1;
} finally {
	await client.end().catch(() => {});
}
