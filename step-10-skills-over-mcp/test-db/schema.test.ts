import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { runTenantTransaction } from "../src/db";
import { copyDemoCompany } from "../src/seed";
import {
	BUSINESS_QUESTIONS,
	answerBusinessQuestion,
	compareDesigns,
	describeSchema,
} from "../src/sales";

let client: Client;

beforeAll(async () => {
	client = new Client({ connectionString: process.env.NEON_DATABASE_URL });
	client.on("error", (error) => {
		console.error("Test database client error:", error.message);
	});
	await client.connect();
});

afterAll(async () => {
	await client.end();
});

async function count(table: string, orgId = "demo-company"): Promise<number> {
	const result = await client.query(
		`SELECT COUNT(*)::int AS count FROM ${table} WHERE org_id = $1`,
		[orgId],
	);
	return result.rows[0].count;
}

async function columnNames(table: string, schema = "public"): Promise<string[]> {
	const result = await client.query(
		`SELECT column_name FROM information_schema.columns
		 WHERE table_schema = $1 AND table_name = $2
		 ORDER BY ordinal_position`,
		[schema, table],
	);
	return result.rows.map((row) => row.column_name);
}

describe("migrations and the flat spreadsheet", () => {
	it("records the numbered migrations in order", async () => {
		const result = await client.query(
			"SELECT name FROM public.schema_migrations ORDER BY name",
		);
		expect(result.rows.map((row) => row.name)).toEqual([
			"001_staging_flat_sales.sql",
			"002_normalize_1nf.sql",
			"003_normalize_2nf.sql",
			"004_normalize_3nf.sql",
			"005_indexes.sql",
			"006_connector_role.sql",
			"007_row_level_security.sql",
			"008_paging_indexes.sql",
			"009_company_settings.sql",
			"010_semantic_search.sql",
			"011_company_playbook.sql",
		]);
	});

	it("applies the same numbered migrations to the dedicated enterprise database", async () => {
		const enterprise = new Client({
			connectionString: process.env.NEON_ENTERPRISE_DATABASE_URL,
		});
		enterprise.on("error", () => {});
		await enterprise.connect();
		try {
			const result = await enterprise.query(
				"SELECT name FROM public.schema_migrations ORDER BY name",
			);
			expect(result.rows.map((row) => row.name)).toEqual([
				"001_staging_flat_sales.sql",
				"002_normalize_1nf.sql",
				"003_normalize_2nf.sql",
				"004_normalize_3nf.sql",
				"005_indexes.sql",
				"006_connector_role.sql",
				"007_row_level_security.sql",
				"008_paging_indexes.sql",
				"009_company_settings.sql",
				"010_semantic_search.sql",
				"011_company_playbook.sql",
			]);
		} finally {
			await enterprise.end().catch(() => {});
		}
	});

	it("adds pgvector policy tables and product descriptions for every company", async () => {
		expect(await columnNames("policy_documents")).toEqual([
			"org_id",
			"document_id",
			"title",
			"updated_at",
			"updated_by",
		]);
		expect(await columnNames("policy_passages")).toEqual([
			"org_id",
			"document_id",
			"line",
			"content",
			"embedding",
		]);
		const extension = await client.query(
			"SELECT extname FROM pg_extension WHERE extname = 'vector'",
		);
		expect(extension.rows).toEqual([{ extname: "vector" }]);
		const described = await client.query(
			`SELECT COUNT(*)::int AS count FROM public.products
			 WHERE org_id = 'demo-company' AND description <> ''`,
		);
		expect(described.rows[0].count).toBe(8);
		const embeddingType = await client.query(
			`SELECT udt_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name = 'policy_passages'
			   AND column_name = 'embedding'`,
		);
		expect(embeddingType.rows).toEqual([{ udt_name: "vector" }]);
	});

	it("loads the messy flat spreadsheet with repeated facts and multi-value cells", async () => {
		expect(await count("staging.flat_sales")).toBe(31);

		const multiValue = await client.query(
			`SELECT order_id FROM staging.flat_sales
			 WHERE org_id = 'demo-company'
			   AND (product_name ~ ',' OR category_name ~ ',' OR customer_name ~ ',')
			 ORDER BY order_id`,
		);
		expect(multiValue.rows.map((row) => row.order_id)).toEqual([
			"ORD-1020",
			"ORD-1021",
			"ORD-1026",
		]);

		const repeated = await client.query(
			`SELECT customer_email, COUNT(DISTINCT customer_city)::int AS cities
			 FROM staging.flat_sales WHERE org_id = 'demo-company'
			 GROUP BY customer_email HAVING COUNT(DISTINCT customer_city) > 1`,
		);
		expect(repeated.rows).toEqual([
			{ customer_email: "ayesha.khan@example.com", cities: 2 },
		]);
	});
});

describe("normal forms", () => {
	it("applies 1NF: every cell holds one value and multi-value rows stay in staging", async () => {
		expect(await count("staging.sales_1nf")).toBe(28);
		const nonAtomic = await client.query(
			`SELECT COUNT(*)::int AS count FROM staging.sales_1nf
			 WHERE product_name ~ ',' OR category_name ~ ',' OR customer_name ~ ','`,
		);
		expect(nonAtomic.rows[0].count).toBe(0);
	});

	it("applies 2NF: each fact depends on the whole key, with no partial copies", async () => {
		expect(await count("public.customers")).toBe(6);
		expect(await count("public.products")).toBe(8);
		expect(await count("public.orders")).toBe(23);
		expect(await count("public.order_items")).toBe(28);
		expect(await columnNames("order_items")).toEqual([
			"org_id",
			"order_id",
			"product_id",
			"quantity",
			"unit_price",
		]);
	});

	it("applies 3NF: the category name lives only in categories", async () => {
		expect(await count("public.categories")).toBe(3);
		expect(await columnNames("products")).toEqual([
			"org_id",
			"product_id",
			"name",
			"unit_price",
			"category_id",
			"description",
			"description_embedding",
		]);
		const duplicates = await client.query(
			`SELECT COUNT(*)::int AS count FROM public.categories
			 WHERE org_id = 'demo-company' AND name = 'Subscriptions'`,
		);
		expect(duplicates.rows[0].count).toBe(1);
	});
});

describe("constraints and the copy on purpose", () => {
	it("puts the company in every primary, unique and foreign key", async () => {
		const schema = await describeSchema(client);
		expect(schema.tables).toHaveLength(5);
		for (const table of schema.tables) {
			expect(table.primaryKey, table.name).toContain("org_id");
			for (const unique of table.unique) {
				expect(unique, `${table.name} unique`).toContain("org_id");
			}
			for (const foreignKey of table.foreignKeys) {
				expect(foreignKey.columns, `${table.name} foreign key`).toContain(
					"org_id",
				);
			}
		}
		const products = schema.tables.find((table) => table.name === "products");
		expect(products?.foreignKeys).toEqual([
			{ columns: ["org_id", "category_id"], references: "categories(org_id, category_id)" },
		]);
	});

	it("rejects bad rows in the database, not only in the tools", async () => {
		await client.query(
			"DELETE FROM public.customers WHERE org_id = 'constraint-test'",
		);
		await expect(
			client.query(
				`INSERT INTO public.customers (org_id, customer_id, name, email, city)
				 VALUES ('constraint-test', 'cus_1', 'A', 'Upper@Example.com', 'Lahore')`,
			),
		).rejects.toThrow(/check constraint/i);

		await expect(
			client.query(
				`INSERT INTO public.customers (org_id, customer_id, name, email, city)
				 VALUES (NULL, 'cus_2', 'A', 'a@example.com', 'Lahore')`,
			),
		).rejects.toThrow(/not-null constraint/i);

		await client.query(
			`INSERT INTO public.customers (org_id, customer_id, name, email, city)
			 VALUES ('constraint-test', 'cus_3', 'A', 'same@example.com', 'Lahore')`,
		);
		await expect(
			client.query(
				`INSERT INTO public.customers (org_id, customer_id, name, email, city)
				 VALUES ('constraint-test', 'cus_4', 'B', 'same@example.com', 'Multan')`,
			),
		).rejects.toThrow(/duplicate key value/i);

		const product = await client.query(
			`SELECT product_id FROM public.products
			 WHERE org_id = 'demo-company' AND name = 'Pro Plan'`,
		);
		await expect(
			client.query(
				`INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
				 VALUES ('demo-company', 'ORD-1001', $1, 0, 10)`,
				[product.rows[0].product_id],
			),
		).rejects.toThrow(/check constraint/i);

		// A row in another company cannot point at this company's order.
		await expect(
			client.query(
				`INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
				 VALUES ('other-company', 'ORD-1001', $1, 1, 10)`,
				[product.rows[0].product_id],
			),
		).rejects.toThrow(/foreign key constraint/i);

		// A customer with orders cannot be deleted, so order history stays valid.
		await expect(
			client.query(
				`DELETE FROM public.customers
				 WHERE org_id = 'demo-company'
				   AND customer_id = (
				     SELECT customer_id FROM public.orders
				     WHERE org_id = 'demo-company' AND order_id = 'ORD-1001'
				   )`,
			),
		).rejects.toThrow(/foreign key constraint/i);
	});

	it("cascades order items when an order is deleted", async () => {
		const cascade = await client.query(
			`SELECT confdeltype FROM pg_constraint
			 WHERE conrelid = 'public.order_items'::regclass
			   AND confrelid = 'public.orders'::regclass`,
		);
		expect(cascade.rows[0]?.confdeltype).toBe("c");
	});

	it("keeps unit_price on order_items as a copy of the sale price", async () => {
		const before = await client.query(
			`SELECT unit_price::text FROM public.order_items
			 WHERE org_id = 'demo-company' AND order_id = 'ORD-1002'`,
		);
		expect(before.rows[0].unit_price).toBe("129.00");

		await client.query(
			`UPDATE public.products SET unit_price = 199.00
			 WHERE org_id = 'demo-company' AND name = 'Pro Plan'`,
		);
		const after = await client.query(
			`SELECT unit_price::text FROM public.order_items
			 WHERE org_id = 'demo-company' AND order_id = 'ORD-1002'`,
		);
		expect(after.rows[0].unit_price).toBe("129.00");

		await client.query(
			`UPDATE public.products SET unit_price = 129.00
			 WHERE org_id = 'demo-company' AND name = 'Pro Plan'`,
		);
	});
});

describe("per-company settings", () => {
	it("stores currency, fiscal year start and sales threshold per company with database checks", async () => {
		expect(await columnNames("company_settings")).toEqual([
			"org_id",
			"currency",
			"fiscal_year_start_month",
			"sales_threshold",
			"updated_at",
			"updated_by",
		]);

		const orgId = `settings-check-${Date.now()}`;
		const connectionString = process.env.NEON_DATABASE_URL!;
		const run = <T>(fn: (client: Client) => Promise<T>) =>
			runTenantTransaction({ connectionString, orgId }, fn);

		await expect(
			run((client) =>
				client.query(
					"INSERT INTO public.company_settings (org_id, currency, updated_by) VALUES ($1, 'usd', 'test')",
					[orgId],
				),
			),
		).rejects.toThrow(/check constraint/i);
		await expect(
			run((client) =>
				client.query(
					"INSERT INTO public.company_settings (org_id, fiscal_year_start_month, updated_by) VALUES ($1, 13, 'test')",
					[orgId],
				),
			),
		).rejects.toThrow(/check constraint/i);
		await expect(
			run((client) =>
				client.query(
					"INSERT INTO public.company_settings (org_id, sales_threshold, updated_by) VALUES ($1, -1, 'test')",
					[orgId],
				),
			),
		).rejects.toThrow(/check constraint/i);

		const inserted = await run((client) =>
			client.query(
				"INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 7, 250000.50, 'test') RETURNING fiscal_year_start_month, sales_threshold::text AS sales_threshold",
				[orgId],
			),
		);
		expect(inserted.rows[0]).toEqual({
			fiscal_year_start_month: 7,
			sales_threshold: "250000.50",
		});
	});

	it("stores the per-company playbook with tight database length and amount checks", async () => {
		expect(await columnNames("company_playbook")).toEqual([
			"org_id",
			"sales_target",
			"product_terms",
			"signoff_steps",
			"updated_at",
			"updated_by",
		]);

		const orgId = `playbook-check-${Date.now()}`;
		const connectionString = process.env.NEON_DATABASE_URL!;
		const run = <T>(fn: (client: Client) => Promise<T>) =>
			runTenantTransaction({ connectionString, orgId }, fn);
		const insert = (columns: string, values: unknown[]) =>
			run((client) =>
				client.query(
					`INSERT INTO public.company_playbook ${columns} VALUES (${values
						.map((_, index) => `$${index + 1}`)
						.join(", ")})`,
					values,
				),
			);

		await expect(
			run((client) =>
				client.query(
					"INSERT INTO public.company_playbook (org_id, updated_by) VALUES ($1, 'test')",
					[orgId],
				),
			),
		).rejects.toThrow(/null value|not-null/i);
		await expect(
			run((client) =>
				client.query(
					`INSERT INTO public.company_playbook
						(org_id, sales_target, product_terms, signoff_steps, updated_by)
					 VALUES ($1, -1, 'Net 30', 'Manager approves', 'test')`,
					[orgId],
				),
			),
		).rejects.toThrow(/check constraint/i);
		await expect(
			run((client) =>
				client.query(
					`INSERT INTO public.company_playbook
						(org_id, sales_target, product_terms, signoff_steps, updated_by)
					 VALUES ($1, 1000, '   ', 'Manager approves', 'test')`,
					[orgId],
				),
			),
		).rejects.toThrow(/check constraint/i);
		await expect(
			insert(
				"(org_id, sales_target, product_terms, signoff_steps, updated_by)",
				[orgId, 1000, "x".repeat(501), "Manager approves", "test"],
			),
		).rejects.toThrow(/check constraint/i);
		await expect(
			insert(
				"(org_id, sales_target, product_terms, signoff_steps, updated_by)",
				[orgId, 1000, "Net 30", "x".repeat(501), "test"],
			),
		).rejects.toThrow(/check constraint/i);

		const inserted = await run((client) =>
			client.query(
				`INSERT INTO public.company_playbook
					(org_id, sales_target, product_terms, signoff_steps, updated_by)
				 VALUES ($1, 250000.50, 'Net 30 on new orders.', 'Manager signs off discounts.', 'test')
				 RETURNING sales_target::text AS sales_target, product_terms, signoff_steps`,
				[orgId],
			),
		);
		expect(inserted.rows[0]).toEqual({
			sales_target: "250000.50",
			product_terms: "Net 30 on new orders.",
			signoff_steps: "Manager signs off discounts.",
		});
	});
});

describe("read-only query functions", () => {
	it("answers all ten named questions and scopes each to one company", async () => {
		const tenant = `test-tenant-${Date.now()}`;
		const counts = await copyDemoCompany(client, tenant);
		expect(counts).toMatchObject({
			"public.customers": 6,
			"public.categories": 3,
			"public.products": 8,
			"public.orders": 23,
			"public.order_items": 28,
			"staging.flat_sales": 31,
		});

		for (const question of BUSINESS_QUESTIONS) {
			const demo = await answerBusinessQuestion(client, "demo-company", question);
			const copy = await answerBusinessQuestion(client, tenant, question);
			expect(copy.rows, question).toEqual(demo.rows);
			expect(copy.rowCount, question).toBeGreaterThan(0);

			const empty = await answerBusinessQuestion(client, "no-such-company", question);
			if (question === "average_order_value") {
				// An aggregate over no orders still returns one summary row.
				expect(empty.rows, question).toEqual([
					{ average_order_value: null, orders: 0 },
				]);
			} else {
				expect(empty.rows, question).toEqual([]);
			}
		}

		const revenue = await answerBusinessQuestion(client, tenant, "monthly_revenue");
		expect(revenue.rows).toHaveLength(12);

		const topProducts = await answerBusinessQuestion(client, tenant, "top_products");
		expect(topProducts.rows[0]).toMatchObject({
			product: "Enterprise Plan",
			revenue: "1996.00",
			units: 4,
		});

		const topCustomers = await answerBusinessQuestion(client, tenant, "top_customers");
		expect(topCustomers.rows[0]).toMatchObject({
			customer: "Ayesha Khan",
			revenue: "1404.00",
		});
	});

	it("compares the flat and normalized designs and reports the anomalies", async () => {
		const result = await compareDesigns(
			client,
			"demo-company",
			"monthly_revenue",
		);

		expect(result.flat).toHaveLength(12);
		expect(result.normalized).toHaveLength(12);
		expect(result.differences.map((difference) => difference.key)).toEqual([
			"2025-10",
			"2025-11",
			"2025-12",
		]);
		expect(result.anomalies.repeatedCustomerDetails).toEqual([
			{ customer_email: "ayesha.khan@example.com", cities: ["Karachi", "Lahore"] },
		]);
		expect(result.anomalies.multiValueCells).toHaveLength(3);
		expect(result.anomalies.inconsistentProductDetails).toEqual([
			{
				product_name: "Pro Plan",
				categories: ["Subscriptions"],
				prices: ["129.00", "149.00"],
			},
		]);
		expect(result.notes).toHaveLength(4);
	});

	it("describes the schema without sample rows", async () => {
		const schema = await describeSchema(client);
		expect(schema.tables.map((table) => table.name)).toEqual([
			"customers",
			"categories",
			"products",
			"orders",
			"order_items",
		]);
		const products = schema.tables.find((table) => table.name === "products");
		expect(products?.columns.map((column) => column.name)).toEqual([
			"org_id",
			"product_id",
			"name",
			"unit_price",
			"category_id",
			"description",
			"description_embedding",
		]);
		expect(schema.notes).toHaveLength(3);
	});
});
