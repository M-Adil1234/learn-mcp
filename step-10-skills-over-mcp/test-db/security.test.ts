import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { runTenantTransaction } from "../src/db";
import { COMPANY_PLAYBOOK_QUERIES } from "../src/company-playbook-sql";
import { COMPANY_SETTINGS_QUERIES } from "../src/company-settings-sql";
import { deterministicEmbedding } from "../src/embed";
import { ORDER_QUERIES } from "../src/orders";
import { missingTenantFilter, queryHasTenantFilter } from "../src/query-check";
import { RETRIEVAL_QUERIES } from "../src/retrieval-sql";
import { TENANT_QUERIES } from "../src/sales";
import { copyDemoCompany } from "../src/seed";

const ownerUrl = process.env.NEON_DATABASE_URL!;
const connectorUrl = process.env.CONNECTOR_DATABASE_URL!;
const enterpriseOwnerUrl = process.env.NEON_ENTERPRISE_DATABASE_URL!;
const enterpriseConnectorUrl = process.env.CONNECTOR_ENTERPRISE_DATABASE_URL!;

const BUSINESS_TABLES = [
	"public.customers",
	"public.categories",
	"public.products",
	"public.orders",
	"public.order_items",
	"public.company_settings",
	"public.company_playbook",
	"public.policy_documents",
	"public.policy_passages",
	"staging.flat_sales",
	"staging.sales_1nf",
];

const PUBLIC_TABLES = [
	"public.customers",
	"public.categories",
	"public.products",
	"public.orders",
	"public.order_items",
	"public.policy_passages",
];

const SETTINGS_TABLE = "public.company_settings";
const PLAYBOOK_TABLE = "public.company_playbook";
const POLICY_DOCUMENTS_TABLE = "public.policy_documents";

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const ORG_A = `matrix-a-${suffix}`;
const ORG_B = `matrix-b-${suffix}`;

let owner: Client;

async function directConnector<T>(fn: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ connectionString: connectorUrl });
	client.on("error", () => {});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		await client.end().catch(() => {});
	}
}

function withConnectorTenant<T>(orgId: string, fn: (client: Client) => Promise<T>) {
	return runTenantTransaction({ connectionString: connectorUrl, orgId }, fn);
}

function withOwnerTenant<T>(orgId: string, fn: (client: Client) => Promise<T>) {
	return runTenantTransaction({ connectionString: ownerUrl, orgId }, fn);
}

async function withEnterpriseConnectorTenant<T>(
	orgId: string,
	fn: (client: Client) => Promise<T>,
) {
	return runTenantTransaction(
		{ connectionString: enterpriseConnectorUrl, orgId },
		fn,
	);
}

async function crossTenantCategoryInsertBlocked(): Promise<boolean> {
	const categoryId = `cat_cross_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
	try {
		await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, $2, $3)",
				[ORG_B, categoryId, `Cross ${categoryId}`],
			),
		);
		return false;
	} catch (error) {
		return /row-level security/i.test(
			error instanceof Error ? error.message : String(error),
		);
	}
}

beforeAll(async () => {
	owner = new Client({ connectionString: ownerUrl });
	owner.on("error", () => {});
	await owner.connect();

	await copyDemoCompany(owner, ORG_A);
	await copyDemoCompany(owner, ORG_B);

	// Add a row that exists only in B so every tool/matrix check can look for it.
	const bIds = await withOwnerTenant(ORG_B, async (client) => {
		const order = await client.query(
			"SELECT customer_id FROM public.orders WHERE org_id = $1 AND order_id = 'ORD-1001'",
			[ORG_B],
		);
		const item = await client.query(
			"SELECT product_id, unit_price::text AS unit_price FROM public.order_items WHERE org_id = $1 AND order_id = 'ORD-1001' LIMIT 1",
			[ORG_B],
		);
		await client.query(
			"INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at) VALUES ($1, $2, $3, $4::date)",
			[ORG_B, "B-ONLY-9001", order.rows[0].customer_id, "2025-12-31"],
		);
		await client.query(
			"INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
			[ORG_B, "B-ONLY-9001", item.rows[0].product_id, 1, item.rows[0].unit_price],
		);
		return {
			customerId: order.rows[0].customer_id as string,
			productId: item.rows[0].product_id as string,
		};
	});
	expect(bIds.customerId).toBeTruthy();
	expect(bIds.productId).toBeTruthy();

	// One company_settings row per company, with distinct values, so the
	// matrix can prove settings are isolated too.
	await withOwnerTenant(ORG_A, (client) =>
		client.query(
			`INSERT INTO public.company_settings
				(org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
			 VALUES ($1, 'USD', 1, 1000.00, $2)`,
			[ORG_A, `owner-${ORG_A}`],
		),
	);
	await withOwnerTenant(ORG_B, (client) =>
		client.query(
			`INSERT INTO public.company_settings
				(org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
			 VALUES ($1, 'PKR', 7, 250000.00, $2)`,
			[ORG_B, `owner-${ORG_B}`],
		),
	);

	// One company_playbook row per company, with distinct values, so the matrix
	// proves playbook rows are isolated too.
	for (const [orgId, marker] of [
		[ORG_A, "Company A playbook: net 30, sales lead signs off."],
		[ORG_B, "Company B playbook: prepaid only, owner signs off."],
	] as Array<[string, string]>) {
		await withOwnerTenant(orgId, (client) =>
			client.query(
				`INSERT INTO public.company_playbook
					(org_id, sales_target, product_terms, signoff_steps, updated_by)
				 VALUES ($1, 1000.00, $2, $3, $1)`,
				[orgId, marker, `${marker} Sign-off recorded.`],
			),
		);
	}

	// One policy document and one passage per company, with a marker unique to
	// each company, so the data matrix proves passage isolation too.
	for (const [orgId, marker] of [
		[ORG_A, "Company A policy: discounts up to 20%."],
		[ORG_B, "Company B policy: discounts up to 5%."],
	] as Array<[string, string]>) {
		await withOwnerTenant(orgId, async (client) => {
			await client.query(
				`INSERT INTO public.policy_documents (org_id, document_id, title, updated_by)
				 VALUES ($1, 'discount-policy.md', $2, $1)`,
				[orgId, `Policy for ${orgId}`],
			);
			await client.query(
				`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
				 VALUES ($1, 'discount-policy.md', 1, $2, $3::vector)`,
				[orgId, marker, JSON.stringify(deterministicEmbedding(marker))],
			);
		});
	}
	// A document for company B used by the cross-company insert attempt below,
	// so that attempt fails on row-level security, not on a foreign key.
	await withOwnerTenant(ORG_B, (client) =>
		client.query(
			`INSERT INTO public.policy_documents (org_id, document_id, title, updated_by)
			 VALUES ($1, 'cross-tenant-target.md', 'Cross target', $1)`,
			[ORG_B],
		),
	);
});

afterAll(async () => {
	await owner.query("DROP POLICY IF EXISTS planted_bug_insert ON public.categories").catch(() => {});
	await owner.end().catch(() => {});
});

describe("least-privilege connector role", () => {
	it("has no BYPASSRLS, is not a superuser and cannot create roles or databases", async () => {
		const result = await owner.query(
			"SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = 'mcp_connector'",
		);
		expect(result.rows).toEqual([
			{
				rolbypassrls: false,
				rolsuper: false,
				rolcreatedb: false,
				rolcreaterole: false,
			},
		]);
	});

	it("can read and write business rows but cannot change the schema, truncate or read migrations", async () => {
		for (const table of PUBLIC_TABLES) {
			for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
				const result = await owner.query(
					"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
					[table, privilege],
				);
				expect(result.rows[0].allowed, `${table} ${privilege}`).toBe(true);
			}
		}
		for (const privilege of ["SELECT", "INSERT", "UPDATE"]) {
			const allowed = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
				[SETTINGS_TABLE, privilege],
			);
			expect(allowed.rows[0].allowed, `${SETTINGS_TABLE} ${privilege}`).toBe(true);
		}
		for (const privilege of ["DELETE", "TRUNCATE"]) {
			const denied = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
				[SETTINGS_TABLE, privilege],
			);
			expect(denied.rows[0].allowed, `${SETTINGS_TABLE} ${privilege}`).toBe(false);
		}
		for (const privilege of ["SELECT", "INSERT", "UPDATE"]) {
			const allowed = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
				[PLAYBOOK_TABLE, privilege],
			);
			expect(allowed.rows[0].allowed, `${PLAYBOOK_TABLE} ${privilege}`).toBe(true);
		}
		for (const privilege of ["DELETE", "TRUNCATE"]) {
			const denied = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
				[PLAYBOOK_TABLE, privilege],
			);
			expect(denied.rows[0].allowed, `${PLAYBOOK_TABLE} ${privilege}`).toBe(false);
		}
		for (const privilege of ["SELECT", "INSERT", "UPDATE"]) {
			const allowed = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
				[POLICY_DOCUMENTS_TABLE, privilege],
			);
			expect(allowed.rows[0].allowed, `${POLICY_DOCUMENTS_TABLE} ${privilege}`).toBe(
				true,
			);
		}
		for (const privilege of ["DELETE", "TRUNCATE"]) {
			const denied = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, $2) AS allowed",
				[POLICY_DOCUMENTS_TABLE, privilege],
			);
			expect(denied.rows[0].allowed, `${POLICY_DOCUMENTS_TABLE} ${privilege}`).toBe(
				false,
			);
		}
		for (const table of ["staging.flat_sales", "staging.sales_1nf"]) {
			const select = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, 'SELECT') AS allowed",
				[table],
			);
			expect(select.rows[0].allowed, table).toBe(true);
			const insert = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, 'INSERT') AS allowed",
				[table],
			);
			expect(insert.rows[0].allowed, `${table} insert`).toBe(false);
		}

		const createSchema = await owner.query(
			"SELECT has_schema_privilege('mcp_connector', 'public', 'CREATE') AS allowed",
		);
		expect(createSchema.rows[0].allowed).toBe(false);
		const migrations = await owner.query(
			"SELECT has_table_privilege('mcp_connector', 'public.schema_migrations', 'SELECT') AS allowed",
		);
		expect(migrations.rows[0].allowed).toBe(false);

		for (const table of BUSINESS_TABLES) {
			const connectorTruncate = await owner.query(
				"SELECT has_table_privilege('mcp_connector', $1, 'TRUNCATE') AS allowed",
				[table],
			);
			expect(connectorTruncate.rows[0].allowed, `connector truncate ${table}`).toBe(false);
			const ownerTruncate = await owner.query(
				"SELECT has_table_privilege(current_user, $1, 'TRUNCATE') AS allowed",
				[table],
			);
			expect(ownerTruncate.rows[0].allowed, `owner truncate ${table}`).toBe(false);
		}
	});

	it("has no reachable SECURITY DEFINER function or non-invoker view", async () => {
		const definer = await owner.query(
			`SELECT p.oid::regprocedure::text AS name
			 FROM pg_proc p
			 JOIN pg_namespace n ON n.oid = p.pronamespace
			 WHERE n.nspname IN ('public', 'staging')
			   AND p.prosecdef
			   AND has_function_privilege('mcp_connector', p.oid, 'EXECUTE')`,
		);
		expect(definer.rows).toEqual([]);

		const views = await owner.query(
			`SELECT n.nspname || '.' || c.relname AS name, c.reloptions
			 FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname IN ('public', 'staging')
			   AND c.relkind IN ('v', 'm')`,
		);
		for (const view of views.rows as Array<{ name: string; reloptions: string[] | null }>) {
			const invoker = (view.reloptions ?? []).some((option) =>
				option.toLowerCase().includes("security_invoker=true"),
			);
			expect(invoker, `${view.name} must be security_invoker`).toBe(true);
		}
	});
});

describe("row-level security catalog", () => {
	it("enables and forces RLS on every business table", async () => {
		const result = await owner.query(
			`SELECT n.nspname || '.' || c.relname AS name,
			        c.relrowsecurity, c.relforcerowsecurity
			 FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname IN ('public', 'staging')
			   AND c.relkind = 'r'
			   AND c.relname <> 'schema_migrations'
			 ORDER BY 1`,
		);
		expect(result.rows.map((row) => row.name)).toEqual([...BUSINESS_TABLES].sort());
		for (const row of result.rows) {
			expect(row.relrowsecurity, `${row.name} enabled`).toBe(true);
			expect(row.relforcerowsecurity, `${row.name} forced`).toBe(true);
		}
	});

	it("has one FOR ALL policy for PUBLIC with USING and WITH CHECK on every business table", async () => {
		const result = await owner.query(
			`SELECT schemaname || '.' || tablename AS name, cmd, roles, qual, with_check
			 FROM pg_policies
			 WHERE schemaname IN ('public', 'staging')
			   AND policyname = 'tenant_isolation'
			 ORDER BY 1`,
		);
		expect(result.rows.map((row) => row.name)).toEqual([...BUSINESS_TABLES].sort());
		for (const row of result.rows) {
			const roles = Array.isArray(row.roles)
				? row.roles
				: String(row.roles).replace(/[{}]/g, "").split(",").filter(Boolean);
			expect(row.cmd, row.name).toBe("ALL");
			expect(roles, row.name).toEqual(["public"]);
			expect(String(row.qual), row.name).toContain("app.tenant_id");
			expect(String(row.with_check), row.name).toContain("app.tenant_id");
		}
	});
});

describe("data matrix (book lesson 19.12)", () => {
	it("company A sees none of company B's rows in any business table", async () => {
		for (const table of BUSINESS_TABLES) {
			const other = await withConnectorTenant(ORG_A, (client) =>
				client.query(`SELECT COUNT(*)::int AS count FROM ${table} WHERE org_id = $1`, [
					ORG_B,
				]),
			);
			expect(other.rows[0].count, `${table} B rows seen by A`).toBe(0);

			const own = await withConnectorTenant(ORG_A, (client) =>
				client.query(`SELECT COUNT(*)::int AS count FROM ${table} WHERE org_id = $1`, [
					ORG_A,
				]),
			);
			expect(own.rows[0].count, `${table} A rows`).toBeGreaterThan(0);
		}
	});

	it("company A cannot update or delete company B's rows", async () => {
		const updated = await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"UPDATE public.orders SET ordered_at = ordered_at WHERE org_id = $1 RETURNING order_id",
				[ORG_B],
			),
		);
		expect(updated.rowCount).toBe(0);

		const deleted = await withConnectorTenant(ORG_A, (client) =>
			client.query("DELETE FROM public.orders WHERE org_id = $1 RETURNING order_id", [
				ORG_B,
			]),
		);
		expect(deleted.rowCount).toBe(0);

		// Settings: another company's row is invisible to SELECT and UPDATE, and
		// the connector role cannot DELETE settings rows at all.
		const otherSettings = await withConnectorTenant(ORG_A, (client) =>
			client.query("SELECT currency FROM public.company_settings WHERE org_id = $1", [
				ORG_B,
			]),
		);
		expect(otherSettings.rowCount).toBe(0);
		const updatedSettings = await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"UPDATE public.company_settings SET currency = 'EUR' WHERE org_id = $1 RETURNING org_id",
				[ORG_B],
			),
		);
		expect(updatedSettings.rowCount).toBe(0);

		// Playbook: another company's row is invisible to SELECT and UPDATE, and
		// the connector role cannot DELETE playbook rows at all.
		const otherPlaybook = await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"SELECT product_terms FROM public.company_playbook WHERE org_id = $1",
				[ORG_B],
			),
		);
		expect(otherPlaybook.rowCount).toBe(0);
		const updatedPlaybook = await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"UPDATE public.company_playbook SET product_terms = 'tampered' WHERE org_id = $1 RETURNING org_id",
				[ORG_B],
			),
		);
		expect(updatedPlaybook.rowCount).toBe(0);
		await expect(
			withConnectorTenant(ORG_A, (client) =>
				client.query("DELETE FROM public.company_playbook WHERE org_id = $1", [ORG_B]),
			),
		).rejects.toThrow(/permission denied/i);
		await expect(
			withConnectorTenant(ORG_A, (client) =>
				client.query("DELETE FROM public.company_settings WHERE org_id = $1", [
					ORG_A,
				]),
			),
		).rejects.toThrow(/permission denied/i);

		// Policy rows: another company's documents and passages are invisible and
		// cannot be updated or deleted through the connector role.
		const otherDocuments = await withConnectorTenant(ORG_A, (client) =>
			client.query("SELECT document_id FROM public.policy_documents WHERE org_id = $1", [
				ORG_B,
			]),
		);
		expect(otherDocuments.rowCount).toBe(0);
		const updatedDocument = await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"UPDATE public.policy_documents SET title = 'hacked' WHERE org_id = $1 RETURNING document_id",
				[ORG_B],
			),
		);
		expect(updatedDocument.rowCount).toBe(0);
		const deletedPassage = await withConnectorTenant(ORG_A, (client) =>
			client.query("DELETE FROM public.policy_passages WHERE org_id = $1 RETURNING line", [
				ORG_B,
			]),
		);
		expect(deletedPassage.rowCount).toBe(0);
		await expect(
			withConnectorTenant(ORG_A, (client) =>
				client.query("DELETE FROM public.policy_documents WHERE org_id = $1", [ORG_A]),
			),
		).rejects.toThrow(/permission denied/i);
	});

	it("company A cannot insert or move rows into company B in any public table", async () => {
		const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
		const bIds = await withConnectorTenant(ORG_B, async (client) => {
			const category = await client.query(
				"SELECT category_id FROM public.categories WHERE org_id = $1 LIMIT 1",
				[ORG_B],
			);
			const order = await client.query(
				"SELECT order_id, customer_id FROM public.orders WHERE org_id = $1 LIMIT 1",
				[ORG_B],
			);
			const item = await client.query(
				"SELECT product_id FROM public.order_items WHERE org_id = $1 LIMIT 1",
				[ORG_B],
			);
			return {
				categoryId: category.rows[0].category_id as string,
				orderId: order.rows[0].order_id as string,
				customerId: order.rows[0].customer_id as string,
				productId: item.rows[0].product_id as string,
			};
		});

		const attempts: Array<{ table: string; sql: string; values: unknown[] }> = [
			{
				table: "public.customers",
				sql: "INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)",
				values: [ORG_B, `cus_cross_${unique}`, "Cross", `cross_${unique}@example.com`, "Lahore"],
			},
			{
				table: "public.categories",
				sql: "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, $2, $3)",
				values: [ORG_B, `cat_cross_${unique}`, `Cross ${unique}`],
			},
			{
				table: "public.products",
				sql: "INSERT INTO public.products (org_id, product_id, name, unit_price, category_id) VALUES ($1, $2, $3, $4, $5)",
				values: [ORG_B, `prd_cross_${unique}`, `Cross ${unique}`, "1.00", bIds.categoryId],
			},
			{
				table: "public.orders",
				sql: "INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at) VALUES ($1, $2, $3, $4::date)",
				values: [ORG_B, `CROSS-${unique}`, bIds.customerId, "2025-01-01"],
			},
			{
				table: "public.order_items",
				sql: "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
				values: [ORG_B, bIds.orderId, bIds.productId, 1, "1.00"],
			},
			{
				table: SETTINGS_TABLE,
				sql: "INSERT INTO public.company_settings (org_id, currency, updated_by) VALUES ($1, 'EUR', 'cross')",
				values: [ORG_B],
			},
			{
				table: "public.policy_documents",
				sql: "INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)",
				values: [ORG_B, `cross-${unique}.md`, "Cross", "cross"],
			},
			{
				table: "public.policy_passages",
				sql: "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)",
				values: [
					ORG_B,
					"cross-tenant-target.md",
					1,
					"Cross-tenant passage",
					JSON.stringify(deterministicEmbedding("Cross-tenant passage")),
				],
			},
		];

		for (const attempt of attempts) {
			await expect(
				withConnectorTenant(ORG_A, (client) =>
					client.query(attempt.sql, attempt.values),
				),
				attempt.table,
			).rejects.toThrow(/row-level security/i);
		}

		// Moving an existing settings row to B is refused by WITH CHECK too.
		await expect(
			withConnectorTenant(ORG_A, (client) =>
				client.query(
					"UPDATE public.company_settings SET org_id = $1 WHERE org_id = $2",
					[ORG_B, ORG_A],
				),
			),
		).rejects.toThrow(/row-level security/i);

		// Moving an existing row to B is refused by WITH CHECK as well.
		const moveId = `cus_move_${unique}`;
		await withConnectorTenant(ORG_A, (client) =>
			client.query(
				"INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)",
				[ORG_A, moveId, "Move Me", `move_${unique}@example.com`, "Lahore"],
			),
		);
		await expect(
			withConnectorTenant(ORG_A, (client) =>
				client.query(
					"UPDATE public.customers SET org_id = $1 WHERE org_id = $2 AND customer_id = $3",
					[ORG_B, ORG_A, moveId],
				),
			),
		).rejects.toThrow(/row-level security/i);
	});

	it("fails closed when no company is set", async () => {
		await directConnector(async (client) => {
			for (const table of BUSINESS_TABLES) {
				const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
				expect(result.rows[0].count, table).toBe(0);
			}
			await expect(
				client.query(
					"INSERT INTO public.categories (org_id, category_id, name) VALUES ('no-tenant', 'cat_no_tenant', 'No tenant')",
				),
			).rejects.toThrow(/row-level security/i);
		});
	});

	it("keeps the company setting transaction-local, so the next request fails closed", async () => {
		await directConnector(async (connector) => {
			await connector.query("BEGIN");
			try {
				await connector.query("SELECT set_config('app.tenant_id', $1, true)", [ORG_A]);
				const inside = await connector.query(
					"SELECT COUNT(*)::int AS count FROM public.orders",
				);
				expect(inside.rows[0].count).toBe(23);
				await connector.query("COMMIT");
			} catch (error) {
				await connector.query("ROLLBACK").catch(() => {});
				throw error;
			}
			const after = await connector.query(
				"SELECT COUNT(*)::int AS count FROM public.orders",
			);
			expect(after.rows[0].count).toBe(0);
		});
	});
});

describe("planted bugs (proof the checks can fail)", () => {
	it("planted bug 1: a WITH CHECK (true) policy is caught by the data matrix", async () => {
		// The normal matrix blocks the cross-company insert.
		expect(await crossTenantCategoryInsertBlocked()).toBe(true);

		await owner.query("DROP POLICY IF EXISTS planted_bug_insert ON public.categories");
		await owner.query(
			"CREATE POLICY planted_bug_insert ON public.categories FOR INSERT TO PUBLIC WITH CHECK (true)",
		);
		try {
			// With the planted policy, the same matrix check no longer blocks it:
			// the matrix would fail, which is how it catches this bug.
			expect(await crossTenantCategoryInsertBlocked()).toBe(false);
		} finally {
			await withOwnerTenant(ORG_B, (client) =>
				client.query(
					"DELETE FROM public.categories WHERE org_id = $1 AND category_id LIKE 'cat_cross_%'",
					[ORG_B],
				),
			).catch(() => {});
			await owner.query("DROP POLICY IF EXISTS planted_bug_insert ON public.categories");
		}
		// After removing the planted bug, the matrix blocks the insert again.
		expect(await crossTenantCategoryInsertBlocked()).toBe(true);
	});

	it("planted bug 2: a query outside forTenant fails closed, so the matrix catches it", async () => {
		// No set_config ran on this connection. The matrix's no-tenant check
		// expects zero rows and a refused write; that is what happens here.
		await directConnector(async (connector) => {
			const rows = await connector.query("SELECT COUNT(*)::int AS count FROM public.orders");
			expect(rows.rows[0].count).toBe(0);
			await expect(
				connector.query(
					"INSERT INTO public.categories (org_id, category_id, name) VALUES ('no-tenant', 'cat_outside', 'Outside')",
				),
			).rejects.toThrow(/row-level security/i);
		});
	});

	it("planted bug 3: a query with no org_id filter is hidden by RLS (matrix passes) but caught by the query check", async () => {
		const badSql = "SELECT order_id, org_id FROM public.orders LIMIT 100";
		const result = await withConnectorTenant(ORG_A, (client) => client.query(badSql));
		expect(result.rows.length).toBeGreaterThan(0);
		expect(result.rows.every((row) => row.org_id === ORG_A)).toBe(true);
		expect(result.rows.some((row) => row.order_id === "B-ONLY-9001")).toBe(false);
		expect(queryHasTenantFilter(badSql)).toBe(false);
	});
});

describe("query check", () => {
	it("every business query includes its company filter", () => {
		const allQueries = [
			...TENANT_QUERIES,
			...ORDER_QUERIES,
			...COMPANY_SETTINGS_QUERIES,
			...COMPANY_PLAYBOOK_QUERIES,
			...RETRIEVAL_QUERIES,
		];
		expect(allQueries.length).toBeGreaterThanOrEqual(30);
		expect(missingTenantFilter(allQueries)).toEqual([]);
	});

	it("flags a SELECT without org_id, even when a JOIN mentions org_id", () => {
		expect(queryHasTenantFilter("SELECT * FROM public.orders LIMIT 5")).toBe(false);
		expect(
			queryHasTenantFilter(
				"SELECT * FROM public.orders o JOIN public.order_items oi ON oi.org_id = o.org_id WHERE o.order_id = $1",
			),
		).toBe(false);
		expect(
			queryHasTenantFilter(
				"SELECT * FROM public.orders o JOIN public.order_items oi ON oi.org_id = o.org_id WHERE o.org_id = $1 AND o.order_id = $2",
			),
		).toBe(true);
		expect(
			queryHasTenantFilter(
				"INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at) VALUES ($1, $2, $3, $4)",
			),
		).toBe(true);
	});
});
