import type { Client } from "pg";

/** The ten named business questions. The model picks a name; it never writes SQL. */
export const BUSINESS_QUESTIONS = [
	"monthly_revenue",
	"top_products",
	"top_customers",
	"revenue_by_category",
	"monthly_order_count",
	"average_order_value",
	"sales_by_city",
	"units_sold_by_product",
	"repeat_customers",
	"monthly_units_sold",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const QUESTION_HELP: Record<BusinessQuestion, string> = {
	monthly_revenue: "Total revenue and units sold for each month, oldest first.",
	top_products: "Top ten products by revenue, with units sold.",
	top_customers: "Top ten customers by revenue, with email.",
	revenue_by_category: "Revenue grouped by product category.",
	monthly_order_count: "Number of distinct orders placed in each month.",
	average_order_value: "Average revenue per order and total order count.",
	sales_by_city: "Revenue grouped by the customer's city.",
	units_sold_by_product: "Top ten products by units sold.",
	repeat_customers: "Customers who placed more than one order, with order counts.",
	monthly_units_sold: "Total units sold in each month.",
};

type QuestionQueries = {
	flat: string;
	normalized: string;
};

const REVENUE = "ROUND(SUM(oi.quantity * oi.unit_price), 2)::text";

const QUESTIONS: Record<BusinessQuestion, QuestionQueries> = {
	monthly_revenue: {
		flat: `SELECT to_char(order_date, 'YYYY-MM') AS month,
			ROUND(SUM(quantity * unit_price), 2)::text AS revenue,
			SUM(quantity)::int AS units
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
		normalized: `SELECT to_char(o.ordered_at, 'YYYY-MM') AS month,
			${REVENUE} AS revenue,
			SUM(oi.quantity)::int AS units
			FROM public.orders o
			JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
	},
	top_products: {
		flat: `SELECT product_name AS product,
			ROUND(SUM(quantity * unit_price), 2)::text AS revenue,
			SUM(quantity)::int AS units
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY product_name ORDER BY SUM(quantity * unit_price) DESC, product_name LIMIT 10`,
		normalized: `SELECT p.name AS product, ${REVENUE} AS revenue, SUM(oi.quantity)::int AS units
			FROM public.order_items oi
			JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			WHERE oi.org_id = $1
			GROUP BY p.name ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name LIMIT 10`,
	},
	top_customers: {
		flat: `SELECT customer_name AS customer, customer_email AS email,
			ROUND(SUM(quantity * unit_price), 2)::text AS revenue
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY customer_name, customer_email
			ORDER BY SUM(quantity * unit_price) DESC, customer_name LIMIT 10`,
		normalized: `SELECT c.customer_id, c.name AS customer, c.email AS email, ${REVENUE} AS revenue
			FROM public.orders o
			JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1
			GROUP BY c.customer_id, c.name, c.email
			ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.name LIMIT 10`,
	},
	revenue_by_category: {
		flat: `SELECT category_name AS category, ROUND(SUM(quantity * unit_price), 2)::text AS revenue
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY category_name ORDER BY SUM(quantity * unit_price) DESC, category_name`,
		normalized: `SELECT cat.name AS category, ${REVENUE} AS revenue
			FROM public.order_items oi
			JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			JOIN public.categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
			WHERE oi.org_id = $1
			GROUP BY cat.name ORDER BY SUM(oi.quantity * oi.unit_price) DESC, cat.name`,
	},
	monthly_order_count: {
		flat: `SELECT to_char(order_date, 'YYYY-MM') AS month, COUNT(DISTINCT order_id)::int AS orders
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
		normalized: `SELECT to_char(ordered_at, 'YYYY-MM') AS month, COUNT(DISTINCT order_id)::int AS orders
			FROM public.orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
	},
	average_order_value: {
		flat: `SELECT ROUND((SUM(quantity * unit_price) / NULLIF(COUNT(DISTINCT order_id), 0))::numeric, 2)::text AS average_order_value,
			COUNT(DISTINCT order_id)::int AS orders
			FROM staging.flat_sales WHERE org_id = $1`,
		normalized: `SELECT ROUND((SUM(oi.quantity * oi.unit_price) / NULLIF(COUNT(DISTINCT o.order_id), 0))::numeric, 2)::text AS average_order_value,
			COUNT(DISTINCT o.order_id)::int AS orders
			FROM public.orders o
			JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1`,
	},
	sales_by_city: {
		flat: `SELECT customer_city AS city, ROUND(SUM(quantity * unit_price), 2)::text AS revenue
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY customer_city ORDER BY SUM(quantity * unit_price) DESC, customer_city`,
		normalized: `SELECT c.city AS city, ${REVENUE} AS revenue
			FROM public.orders o
			JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1
			GROUP BY c.city ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.city`,
	},
	units_sold_by_product: {
		flat: `SELECT product_name AS product, SUM(quantity)::int AS units
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY product_name ORDER BY SUM(quantity) DESC, product_name LIMIT 10`,
		normalized: `SELECT p.name AS product, SUM(oi.quantity)::int AS units
			FROM public.order_items oi
			JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			WHERE oi.org_id = $1
			GROUP BY p.name ORDER BY SUM(oi.quantity) DESC, p.name LIMIT 10`,
	},
	repeat_customers: {
		flat: `SELECT customer_name AS customer, customer_email AS email, COUNT(DISTINCT order_id)::int AS orders
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY customer_name, customer_email HAVING COUNT(DISTINCT order_id) > 1
			ORDER BY 3 DESC, customer_name`,
		normalized: `SELECT c.name AS customer, c.email AS email, COUNT(DISTINCT o.order_id)::int AS orders
			FROM public.orders o
			JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			WHERE o.org_id = $1
			GROUP BY c.customer_id, c.name, c.email HAVING COUNT(DISTINCT o.order_id) > 1
			ORDER BY 3 DESC, c.name`,
	},
	monthly_units_sold: {
		flat: `SELECT to_char(order_date, 'YYYY-MM') AS month, SUM(quantity)::int AS units
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
		normalized: `SELECT to_char(o.ordered_at, 'YYYY-MM') AS month, SUM(oi.quantity)::int AS units
			FROM public.orders o
			JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
	},
};

const ANOMALY_QUERIES = {
	repeatedCustomerDetails: `SELECT customer_email, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
		 FROM staging.flat_sales WHERE org_id = $1
		 GROUP BY customer_email HAVING COUNT(DISTINCT customer_city) > 1
		 ORDER BY customer_email`,
	multiValueCells: `SELECT order_id, product_name, category_name
		 FROM staging.flat_sales
		 WHERE org_id = $1
		   AND (product_name ~ ',' OR category_name ~ ',' OR customer_name ~ ',')
		 ORDER BY order_id`,
	inconsistentProductDetails: `SELECT product_name,
		        array_agg(DISTINCT category_name ORDER BY category_name) AS categories,
		        array_agg(DISTINCT unit_price::text ORDER BY unit_price::text) AS prices
		 FROM staging.flat_sales WHERE org_id = $1
		 GROUP BY product_name
		 HAVING COUNT(DISTINCT category_name) > 1 OR COUNT(DISTINCT unit_price) > 1
		 ORDER BY product_name`,
} as const;

/**
 * Every business-data query in this file, exported for the query check.
 * Each one must carry its company filter (`org_id = ...`); the check fails
 * when a new query forgets it.
 */
export const TENANT_QUERIES: Array<{ name: string; sql: string }> = [
	...Object.entries(QUESTIONS).flatMap(([question, definition]) => [
		{ name: `${question}.flat`, sql: definition.flat },
		{ name: `${question}.normalized`, sql: definition.normalized },
	]),
	...Object.entries(ANOMALY_QUERIES).map(([name, sql]) => ({
		name: `compare_designs.${name}`,
		sql,
	})),
];

export type SalesRow = Record<string, unknown>;

export type AnswerResult = {
	question: BusinessQuestion;
	rows: SalesRow[];
	rowCount: number;
};

/** Run one of the ten named, fixed, parameterized queries scoped to one company. */
export async function answerBusinessQuestion(
	client: Pick<Client, "query">,
	orgId: string,
	question: BusinessQuestion,
): Promise<AnswerResult> {
	const definition = QUESTIONS[question];
	if (!definition) throw new Error(`Unknown business question: ${String(question)}`);
	const result = await client.query(definition.normalized, [orgId]);
	const rows = result.rows as SalesRow[];
	return { question, rows, rowCount: result.rowCount ?? rows.length };
}

export type SchemaColumn = {
	name: string;
	type: string;
	nullable: boolean;
	default: string | null;
};

export type SchemaForeignKey = {
	columns: string[];
	references: string;
};

export type SchemaTable = {
	name: string;
	columns: SchemaColumn[];
	primaryKey: string[];
	unique: string[][];
	foreignKeys: SchemaForeignKey[];
};

export type SchemaDescription = {
	tables: SchemaTable[];
	notes: string[];
};

const NORMALIZED_TABLES = [
	"customers",
	"categories",
	"products",
	"orders",
	"order_items",
];

/** Describe the normalized public tables, their columns, keys and links. */
export async function describeSchema(
	client: Pick<Client, "query">,
): Promise<SchemaDescription> {
	const columns = await client.query(
		`SELECT table_name, column_name, data_type, is_nullable, column_default
		 FROM information_schema.columns
		 WHERE table_schema = 'public' AND table_name = ANY($1::text[])
		 ORDER BY table_name, ordinal_position`,
		[NORMALIZED_TABLES],
	);
	const keys = await client.query(
		`SELECT tc.table_name, tc.constraint_type, tc.constraint_name, kcu.column_name, kcu.ordinal_position
		 FROM information_schema.table_constraints tc
		 JOIN information_schema.key_column_usage kcu
		   ON kcu.constraint_schema = tc.constraint_schema
		  AND kcu.constraint_name = tc.constraint_name
		  AND kcu.table_name = tc.table_name
		 WHERE tc.table_schema = 'public' AND tc.table_name = ANY($1::text[])
		   AND tc.constraint_type IN ('PRIMARY KEY', 'UNIQUE')
		 ORDER BY tc.table_name, tc.constraint_name, kcu.ordinal_position`,
		[NORMALIZED_TABLES],
	);
	const foreignKeys = await client.query(
		`SELECT t.relname AS table_name, c.conname AS constraint_name,
		        a.attname AS column_name, k.ord AS position,
		        rt.relname AS ref_table, ra.attname AS ref_column
		 FROM pg_constraint c
		 JOIN pg_class t ON t.oid = c.conrelid
		 JOIN pg_namespace n ON n.oid = t.relnamespace
		 CROSS JOIN LATERAL unnest(c.conkey, c.confkey)
		   WITH ORDINALITY AS k(attnum, refattnum, ord)
		 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
		 JOIN pg_class rt ON rt.oid = c.confrelid
		 JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = k.refattnum
		 WHERE c.contype = 'f' AND n.nspname = 'public' AND t.relname = ANY($1::text[])
		 ORDER BY t.relname, c.conname, k.ord`,
		[NORMALIZED_TABLES],
	);

	const byTable = new Map<string, SchemaTable>();
	for (const name of NORMALIZED_TABLES) {
		byTable.set(name, {
			name,
			columns: [],
			primaryKey: [],
			unique: [],
			foreignKeys: [],
		});
	}
	for (const row of columns.rows) {
		const table = byTable.get(row.table_name);
		if (!table) continue;
		table.columns.push({
			name: row.column_name,
			type: row.data_type,
			nullable: row.is_nullable === "YES",
			default: row.column_default ?? null,
		});
	}
	const keyGroups = new Map<string, { table: string; columns: string[] }>();
	for (const row of keys.rows) {
		const key = `${row.table_name}:${row.constraint_name}`;
		const group: { table: string; columns: string[] } =
			keyGroups.get(key) ?? { table: row.table_name, columns: [] };
		group.columns.push(row.column_name);
		keyGroups.set(key, group);
	}
	for (const row of keys.rows) {
		const table = byTable.get(row.table_name);
		if (!table) continue;
		const group = keyGroups.get(`${row.table_name}:${row.constraint_name}`);
		if (!group) continue;
		if (row.constraint_type === "PRIMARY KEY") {
			if (!table.primaryKey.length) table.primaryKey = group.columns;
		} else if (
			!table.unique.some((cols) => cols.join(",") === group.columns.join(","))
		) {
			table.unique.push(group.columns);
		}
	}
	const fkGroups = new Map<
		string,
		{ table: string; columns: string[]; refTable: string; refColumns: string[] }
	>();
	for (const row of foreignKeys.rows) {
		const key = `${row.table_name}:${row.constraint_name}`;
		const group: {
			table: string;
			columns: string[];
			refTable: string;
			refColumns: string[];
		} = fkGroups.get(key) ?? {
			table: row.table_name,
			columns: [],
			refTable: row.ref_table,
			refColumns: [],
		};
		if (!group.columns.includes(row.column_name)) group.columns.push(row.column_name);
		if (!group.refColumns.includes(row.ref_column)) group.refColumns.push(row.ref_column);
		fkGroups.set(key, group);
	}
	for (const group of fkGroups.values()) {
		const table = byTable.get(group.table);
		if (!table) continue;
		table.foreignKeys.push({
			columns: group.columns,
			references: `${group.refTable}(${group.refColumns.join(", ")})`,
		});
	}

	return {
		tables: NORMALIZED_TABLES.map((name) => byTable.get(name)!),
		notes: [
			"Every table has org_id and every primary key, unique key and foreign key includes org_id, so one company's rows can never link to another company's rows.",
			"order_items keeps unit_price as a deliberate copy of the price at the time of sale, so a later catalog price change never rewrites old orders.",
			"staging.flat_sales is the raw one-row-per-order-line spreadsheet used by compare_designs; staging.sales_1nf is its atomic 1NF version.",
		],
	};
}

export type CompareAnomalies = {
	repeatedCustomerDetails: Array<{ customer_email: string; cities: string[] }>;
	multiValueCells: Array<{
		order_id: string;
		product_name: string;
		category_name: string;
	}>;
	inconsistentProductDetails: Array<{
		product_name: string;
		categories: string[];
		prices: string[];
	}>;
};

export type CompareResult = {
	question: BusinessQuestion;
	flat: SalesRow[];
	normalized: SalesRow[];
	differences: Array<{
		key: string;
		flat: SalesRow | null;
		normalized: SalesRow | null;
	}>;
	anomalies: CompareAnomalies;
	notes: string[];
};

function rowKey(row: SalesRow): string {
	const first = Object.values(row)[0];
	return first === null || first === undefined ? "(null)" : String(first);
}

/**
 * Run the same named question against staging.flat_sales and the normalized
 * tables for one company, compare the results, and report flat-table
 * anomalies (update, insert and delete anomalies).
 */
export async function compareDesigns(
	client: Pick<Client, "query">,
	orgId: string,
	question: BusinessQuestion,
): Promise<CompareResult> {
	const definition = QUESTIONS[question];
	if (!definition) throw new Error(`Unknown business question: ${String(question)}`);
	const flatResult = await client.query(definition.flat, [orgId]);
	const normalizedResult = await client.query(definition.normalized, [orgId]);
	const repeated = await client.query(ANOMALY_QUERIES.repeatedCustomerDetails, [
		orgId,
	]);
	const multiValue = await client.query(ANOMALY_QUERIES.multiValueCells, [orgId]);
	const inconsistent = await client.query(
		ANOMALY_QUERIES.inconsistentProductDetails,
		[orgId],
	);

	const flat = flatResult.rows as SalesRow[];
	const normalized = normalizedResult.rows as SalesRow[];
	const flatByKey = new Map(flat.map((row) => [rowKey(row), row]));
	const normalizedByKey = new Map(normalized.map((row) => [rowKey(row), row]));
	const keys = [...new Set([...flatByKey.keys(), ...normalizedByKey.keys()])].sort();
	const differences = [];
	for (const key of keys) {
		const flatRow = flatByKey.get(key) ?? null;
		const normalizedRow = normalizedByKey.get(key) ?? null;
		if (JSON.stringify(flatRow) !== JSON.stringify(normalizedRow)) {
			differences.push({ key, flat: flatRow, normalized: normalizedRow });
		}
	}

	return {
		question,
		flat,
		normalized,
		differences,
		anomalies: {
			repeatedCustomerDetails: repeated.rows as CompareAnomalies["repeatedCustomerDetails"],
			multiValueCells: multiValue.rows as CompareAnomalies["multiValueCells"],
			inconsistentProductDetails:
				inconsistent.rows as CompareAnomalies["inconsistentProductDetails"],
		},
		notes: [
			"Update anomaly: a customer's name, email and city are copied onto every order line, so changing a city means finding and updating every row; staging.flat_sales has one customer with two cities.",
			"Insert anomaly: a new product or category cannot be stored in the flat table without an order line, and its details must be repeated on every line.",
			"Delete anomaly: deleting the last order line for a customer or product also deletes the only copy of its details.",
			"Multi-value cells: a few staging rows put several products and categories in one cell; those rows break 1NF and are left out of the normalized tables, which makes flat and normalized totals differ.",
		],
	};
}

/** Small text table for MCP text content. */
export function formatRows(rows: SalesRow[]): string {
	if (rows.length === 0) return "(no rows)";
	const columns = Object.keys(rows[0]);
	const lines = [
		columns.join(" | "),
		...rows.map((row) =>
			columns.map((column) => {
				const value = row[column];
				return Array.isArray(value) ? value.join(", ") : String(value ?? "");
			}).join(" | "),
		),
	];
	return lines.join("\n");
}
