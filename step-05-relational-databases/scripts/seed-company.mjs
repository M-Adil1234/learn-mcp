import { Client } from "pg";

if (!process.env.NEON_DATABASE_URL) {
	try {
		process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
	} catch {
		// No .dev.vars; rely on the environment.
	}
}

const targetOrgId = process.argv[2];
if (!targetOrgId) {
	console.error("Usage: npm run seed -- <your-company-org-id>");
	process.exit(1);
}
const connectionString = process.env.NEON_DATABASE_URL;
if (!connectionString) {
	console.error(
		"NEON_DATABASE_URL is required. Add it to step-05-relational-databases/.dev.vars or set it in the environment.",
	);
	process.exit(1);
}

const demoOrgId = "demo-company";
if (targetOrgId === demoOrgId) {
	console.error("Choose your own company org id, not the demo company.");
	process.exit(1);
}

const tablesInDeleteOrder = [
	"staging.flat_sales",
	"public.order_items",
	"public.orders",
	"public.products",
	"public.categories",
	"public.customers",
];

const client = new Client({ connectionString });
client.on("error", (error) => {
	console.error("Neon client error:", error.message);
});
await client.connect();
try {
	await client.query("BEGIN");
	for (const table of tablesInDeleteOrder) {
		await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [targetOrgId]);
	}
	const counts = {};
	const copy = async (table, columns) => {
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
	await copy("public.products", ["product_id", "name", "category_id", "unit_price"]);
	await copy("public.orders", ["order_id", "customer_id", "ordered_at"]);
	await copy("public.order_items", ["order_id", "product_id", "quantity", "unit_price"]);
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
	console.log("Seed complete for company", targetOrgId);
	for (const [table, count] of Object.entries(counts)) {
		console.log(`  ${table}: ${count} rows`);
	}
} catch (error) {
	await client.query("ROLLBACK").catch(() => {});
	console.error("Seed failed:", error.message);
	process.exitCode = 1;
} finally {
	await client.end().catch(() => {});
}
