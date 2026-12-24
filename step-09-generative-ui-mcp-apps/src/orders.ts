import type { Client } from "pg";
import {
	answerBusinessQuestion,
	type BusinessQuestion,
	type SalesRow,
} from "./sales";

export class OrderValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OrderValidationError";
	}
}

function isIsoDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const parsed = new Date(`${value}T00:00:00.000Z`);
	return (
		!Number.isNaN(parsed.getTime()) &&
		parsed.toISOString().slice(0, 10) === value
	);
}

function encodeCursor(orderedAt: string, orderId: string): string {
	const raw = `${orderedAt}|${orderId}`;
	return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeCursor(cursor: string): { orderedAt: string; orderId: string } {
	try {
		const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
		const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
		const separator = raw.indexOf("|");
		if (separator <= 0 || separator === raw.length - 1) {
			throw new Error("bad cursor");
		}
		const orderedAt = raw.slice(0, separator);
		const orderId = raw.slice(separator + 1);
		if (!isIsoDate(orderedAt) || orderId.length > 100) {
			throw new Error("bad cursor");
		}
		return { orderedAt, orderId };
	} catch {
		throw new OrderValidationError(
			"The cursor is invalid. Start again without a cursor to get the first page.",
		);
	}
}

export type ListOrdersInput = {
	limit?: number;
	cursor?: string;
	from?: string;
	to?: string;
	customer?: string;
	product?: string;
};

export type OrderItemRow = {
	product_id: string;
	product_name: string;
	quantity: number;
	unit_price: string;
	line_total: string;
};

export type OrderRow = {
	order_id: string;
	ordered_at: string;
	customer_id: string;
	customer_name: string;
	customer_email: string;
	total: string;
	units: number;
	items: OrderItemRow[];
};

export type ListOrdersResult = {
	orders: OrderRow[];
	page: {
		limit: number;
		returned: number;
		hasMore: boolean;
		nextCursor: string | null;
	};
	summary: {
		matchingOrders: number;
		matchingRevenue: string;
	};
};

export const LIST_ORDERS_SELECT = `SELECT
	o.order_id,
	o.ordered_at::text AS ordered_at,
	o.customer_id,
	c.name AS customer_name,
	c.email AS customer_email,
	COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS total,
	COALESCE(SUM(oi.quantity), 0)::int AS units
FROM public.orders o
JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1`;

export const LIST_ORDERS_SUMMARY = `SELECT
	COUNT(DISTINCT o.order_id)::int AS matching_orders,
	COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS matching_revenue
FROM public.orders o
JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1`;

export const LIST_ORDERS_ITEMS = `SELECT
	oi.order_id,
	oi.product_id,
	p.name AS product_name,
	oi.quantity,
	oi.unit_price::text AS unit_price,
	(oi.quantity * oi.unit_price)::text AS line_total
FROM public.order_items oi
JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
WHERE oi.org_id = $1 AND oi.order_id = ANY($2::text[])
ORDER BY oi.order_id, p.name`;

function buildOrderFilters(
	input: ListOrdersInput,
	startIndex: number,
): { clauses: string[]; values: unknown[] } {
	const clauses: string[] = [];
	const values: unknown[] = [];
	const add = (value: unknown) => {
		values.push(value);
		return `$${startIndex + values.length - 1}`;
	};

	if (input.from) {
		if (!isIsoDate(input.from)) {
			throw new OrderValidationError("from must be a valid date in YYYY-MM-DD format.");
		}
		clauses.push(`o.ordered_at >= ${add(input.from)}::date`);
	}
	if (input.to) {
		if (!isIsoDate(input.to)) {
			throw new OrderValidationError("to must be a valid date in YYYY-MM-DD format.");
		}
		clauses.push(`o.ordered_at <= ${add(input.to)}::date`);
	}
	if (input.customer) {
		const placeholder = add(input.customer);
		clauses.push(
			`(c.name ILIKE '%' || ${placeholder} || '%' OR c.email ILIKE '%' || ${placeholder} || '%' OR c.customer_id ILIKE '%' || ${placeholder} || '%')`,
		);
	}
	if (input.product) {
		const placeholder = add(input.product);
		clauses.push(
			`EXISTS (
				SELECT 1
				FROM public.order_items oi2
				JOIN public.products p2
				  ON p2.org_id = oi2.org_id AND p2.product_id = oi2.product_id
				WHERE oi2.org_id = o.org_id
				  AND oi2.order_id = o.order_id
				  AND (p2.name ILIKE '%' || ${placeholder} || '%' OR p2.product_id ILIKE '%' || ${placeholder} || '%')
			)`,
		);
	}
	return { clauses, values };
}

export async function listOrders(
	client: Pick<Client, "query">,
	orgId: string,
	input: ListOrdersInput,
): Promise<ListOrdersResult> {
	const limit = input.limit ?? 10;
	if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
		throw new OrderValidationError("limit must be a whole number between 1 and 50.");
	}
	if (input.from && input.to && input.from > input.to) {
		throw new OrderValidationError("from must be on or before to.");
	}

	const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
	const filters = buildOrderFilters(input, 2);
	const mainClauses = [...filters.clauses];
	const mainValues = [...filters.values];
	if (cursor) {
		const datePlaceholder = `$${2 + mainValues.length}`;
		const idPlaceholder = `$${3 + mainValues.length}`;
		mainClauses.push(
			`(o.ordered_at, o.order_id) < (${datePlaceholder}::date, ${idPlaceholder})`,
		);
		mainValues.push(cursor.orderedAt, cursor.orderId);
	}
	const limitPlaceholder = `$${2 + mainValues.length}`;
	const whereExtra = mainClauses.length ? ` AND ${mainClauses.join(" AND ")}` : "";
	const pageResult = await client.query(
		`${LIST_ORDERS_SELECT}${whereExtra}
		 GROUP BY o.org_id, o.order_id, o.ordered_at, o.customer_id, c.name, c.email
		 ORDER BY o.ordered_at DESC, o.order_id DESC
		 LIMIT ${limitPlaceholder}`,
		[orgId, ...mainValues, limit + 1],
	);

	const fetched = pageResult.rows as Array<{
		order_id: string;
		ordered_at: string;
		customer_id: string;
		customer_name: string;
		customer_email: string;
		total: string;
		units: number;
	}>;
	const hasMore = fetched.length > limit;
	const pageRows = fetched.slice(0, limit);
	const last = pageRows[pageRows.length - 1];
	const nextCursor =
		hasMore && last ? encodeCursor(last.ordered_at, last.order_id) : null;

	const summaryWhere = filters.clauses.length
		? ` AND ${filters.clauses.join(" AND ")}`
		: "";
	const summaryResult = await client.query(
		`${LIST_ORDERS_SUMMARY}${summaryWhere}`,
		[orgId, ...filters.values],
	);
	const summaryRow = summaryResult.rows[0] as
		| { matching_orders: number; matching_revenue: string }
		| undefined;

	const orderIds = pageRows.map((row) => row.order_id);
	const itemsByOrder = new Map<string, OrderItemRow[]>();
	if (orderIds.length > 0) {
		const itemsResult = await client.query(LIST_ORDERS_ITEMS, [
			orgId,
			orderIds,
		]);
		for (const item of itemsResult.rows as Array<OrderItemRow & { order_id: string }>) {
			const list = itemsByOrder.get(item.order_id) ?? [];
			list.push({
				product_id: item.product_id,
				product_name: item.product_name,
				quantity: item.quantity,
				unit_price: item.unit_price,
				line_total: item.line_total,
			});
			itemsByOrder.set(item.order_id, list);
		}
	}

	return {
		orders: pageRows.map((row) => ({
			...row,
			items: itemsByOrder.get(row.order_id) ?? [],
		})),
		page: {
			limit,
			returned: pageRows.length,
			hasMore,
			nextCursor,
		},
		summary: {
			matchingOrders: summaryRow?.matching_orders ?? 0,
			matchingRevenue: summaryRow?.matching_revenue ?? "0",
		},
	};
}

export type SummaryGroupBy = "month" | "product" | "customer";

export type GetSalesSummaryInput = {
	groupBy: SummaryGroupBy;
	from?: string;
	to?: string;
	limit?: number;
};

export type GetSalesSummaryResult = {
	groupBy: SummaryGroupBy;
	rows: SalesRow[];
	rowCount: number;
	filters: { from: string | null; to: string | null };
	note: string;
};

export const SUMMARY_QUERIES: Record<SummaryGroupBy, string> = {
	month: `SELECT
		to_char(o.ordered_at, 'YYYY-MM') AS month,
		ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue,
		SUM(oi.quantity)::int AS units,
		COUNT(DISTINCT o.order_id)::int AS orders
	FROM public.orders o
	JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
	WHERE o.org_id = $1`,
	product: `SELECT
		p.product_id,
		p.name AS product,
		ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue,
		SUM(oi.quantity)::int AS units
	FROM public.orders o
	JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
	JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
	WHERE o.org_id = $1`,
	customer: `SELECT
		c.customer_id,
		c.name AS customer,
		c.email,
		ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue,
		COUNT(DISTINCT o.order_id)::int AS orders
	FROM public.orders o
	JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
	JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
	WHERE o.org_id = $1`,
};

export async function getSalesSummary(
	client: Pick<Client, "query">,
	orgId: string,
	input: GetSalesSummaryInput,
): Promise<GetSalesSummaryResult> {
	const groupBy = input.groupBy;
	if (!["month", "product", "customer"].includes(groupBy)) {
		throw new OrderValidationError(
			"groupBy must be one of: month, product, customer.",
		);
	}
	const defaultLimit = groupBy === "month" ? 24 : 10;
	const limit = input.limit ?? defaultLimit;
	if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
		throw new OrderValidationError("limit must be a whole number between 1 and 50.");
	}
	if (input.from && !isIsoDate(input.from)) {
		throw new OrderValidationError("from must be a valid date in YYYY-MM-DD format.");
	}
	if (input.to && !isIsoDate(input.to)) {
		throw new OrderValidationError("to must be a valid date in YYYY-MM-DD format.");
	}
	if (input.from && input.to && input.from > input.to) {
		throw new OrderValidationError("from must be on or before to.");
	}

	// Reuse the reviewed queries behind answer_business_question when no date
	// range is needed and the requested limit fits their built-in top ten.
	if (!input.from && !input.to && (groupBy === "month" || limit <= 10)) {
		const question: BusinessQuestion =
			groupBy === "month"
				? "monthly_revenue"
				: groupBy === "product"
					? "top_products"
					: "top_customers";
		const answer = await answerBusinessQuestion(client, orgId, question);
		const rows = answer.rows.slice(0, limit);
		return {
			groupBy,
			rows,
			rowCount: rows.length,
			filters: { from: null, to: null },
			note: "Reused the reviewed query behind answer_business_question; results are scoped to your company.",
		};
	}

	const values: unknown[] = [];
	const clauses: string[] = [];
	const add = (value: unknown) => {
		values.push(value);
		return `$${1 + values.length}`;
	};
	if (input.from) clauses.push(`o.ordered_at >= ${add(input.from)}::date`);
	if (input.to) clauses.push(`o.ordered_at <= ${add(input.to)}::date`);
	const whereExtra = clauses.length ? ` AND ${clauses.join(" AND ")}` : "";

	let tail: string;
	if (groupBy === "month") {
		tail = ` GROUP BY 1 ORDER BY 1 LIMIT ${add(limit)}`;
	} else if (groupBy === "product") {
		tail = ` GROUP BY p.product_id, p.name ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name LIMIT ${add(limit)}`;
	} else {
		tail = ` GROUP BY c.customer_id, c.name, c.email ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.name LIMIT ${add(limit)}`;
	}

	const result = await client.query(
		`${SUMMARY_QUERIES[groupBy]}${whereExtra}${tail}`,
		[orgId, ...values],
	);
	const rows = result.rows as SalesRow[];
	return {
		groupBy,
		rows,
		rowCount: rows.length,
		filters: { from: input.from ?? null, to: input.to ?? null },
		note: "Fixed, parameterized query scoped to your company and filtered by the requested date range.",
	};
}

export type CreateOrderInput = {
	customer_id: string;
	ordered_at?: string;
	items: Array<{ product_id: string; quantity: number }>;
};

export type CreateOrderResult = {
	order: {
		order_id: string;
		customer_id: string;
		customer_name: string;
		customer_email: string;
		ordered_at: string;
		items: OrderItemRow[];
		total: string;
	};
};

export const CREATE_ORDER_CUSTOMER = `SELECT customer_id, name, email
	FROM public.customers
	WHERE org_id = $1 AND customer_id = $2`;

export const CREATE_ORDER_PRODUCTS = `SELECT product_id, name, unit_price::text AS unit_price
	FROM public.products
	WHERE org_id = $1 AND product_id = ANY($2::text[])`;

export const CREATE_ORDER_INSERT = `INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
	VALUES ($1, $2, $3, $4::date)`;

export const CREATE_ORDER_ITEM = `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
	VALUES ($1, $2, $3, $4, $5)`;

export const CREATE_ORDER_TOTAL = `SELECT ROUND(SUM(quantity * unit_price), 2)::text AS total
	FROM public.order_items
	WHERE org_id = $1 AND order_id = $2`;

function toCents(value: string): number {
	const [whole, fraction = ""] = value.split(".");
	return Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
}

function fromCents(value: number): string {
	return `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;
}

export async function createOrder(
	client: Pick<Client, "query">,
	orgId: string,
	input: CreateOrderInput,
): Promise<CreateOrderResult> {
	const customerId = String(input.customer_id ?? "").trim();
	if (!customerId || customerId.length > 100) {
		throw new OrderValidationError("A customer_id is required (up to 100 characters).");
	}
	if (!Array.isArray(input.items) || input.items.length === 0) {
		throw new OrderValidationError("Add at least one item to the order.");
	}
	if (input.items.length > 50) {
		throw new OrderValidationError("An order can have at most 50 items.");
	}
	const seen = new Set<string>();
	const items: Array<{ product_id: string; quantity: number }> = [];
	for (const raw of input.items) {
		const productId = String(raw?.product_id ?? "").trim();
		const quantity = Number(raw?.quantity);
		if (!productId || productId.length > 100) {
			throw new OrderValidationError("Each item needs a product_id (up to 100 characters).");
		}
		if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
			throw new OrderValidationError(
				"Quantity must be a whole number between 1 and 1000.",
			);
		}
		if (seen.has(productId)) {
			throw new OrderValidationError("Each product may appear only once in an order.");
		}
		seen.add(productId);
		items.push({ product_id: productId, quantity });
	}
	const orderedAt = input.ordered_at ?? new Date().toISOString().slice(0, 10);
	if (!isIsoDate(orderedAt)) {
		throw new OrderValidationError("ordered_at must be a valid date in YYYY-MM-DD format.");
	}

	const customerResult = await client.query(CREATE_ORDER_CUSTOMER, [
		orgId,
		customerId,
	]);
	const customer = customerResult.rows[0] as
		| { customer_id: string; name: string; email: string }
		| undefined;
	if (!customer) {
		throw new OrderValidationError("Customer not found for this company.");
	}

	const productIds = items.map((item) => item.product_id);
	const productsResult = await client.query(CREATE_ORDER_PRODUCTS, [
		orgId,
		productIds,
	]);
	const products = new Map(
		(
			productsResult.rows as Array<{
				product_id: string;
				name: string;
				unit_price: string;
			}>
		).map((row) => [row.product_id, row]),
	);
	if (products.size !== productIds.length) {
		throw new OrderValidationError("One or more products were not found for this company.");
	}

	const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${crypto
		.randomUUID()
		.slice(0, 6)
		.toUpperCase()}`;
	await client.query(CREATE_ORDER_INSERT, [
		orgId,
		orderId,
		customerId,
		orderedAt,
	]);

	const orderItems: OrderItemRow[] = [];
	let totalCents = 0;
	for (const item of items) {
		const product = products.get(item.product_id)!;
		await client.query(CREATE_ORDER_ITEM, [
			orgId,
			orderId,
			item.product_id,
			item.quantity,
			product.unit_price,
		]);
		const lineCents = toCents(product.unit_price) * item.quantity;
		totalCents += lineCents;
		orderItems.push({
			product_id: item.product_id,
			product_name: product.name,
			quantity: item.quantity,
			unit_price: product.unit_price,
			line_total: fromCents(lineCents),
		});
	}

	// Read the total back from the database so the response matches what was
	// stored, including numeric rounding.
	const totalResult = await client.query(CREATE_ORDER_TOTAL, [orgId, orderId]);
	const total = (totalResult.rows[0] as { total: string } | undefined)?.total ??
		fromCents(totalCents);

	return {
		order: {
			order_id: orderId,
			customer_id: customerId,
			customer_name: customer.name,
			customer_email: customer.email,
			ordered_at: orderedAt,
			items: orderItems,
			total,
		},
	};
}

export type OrderFormCustomer = {
	customer_id: string;
	name: string;
	email: string;
};

export type OrderFormProduct = {
	product_id: string;
	name: string;
	unit_price: string;
};

export type OrderFormOptionsResult = {
	customers: OrderFormCustomer[];
	products: OrderFormProduct[];
};

export const ORDER_FORM_CUSTOMERS = `SELECT customer_id, name, email
	FROM public.customers
	WHERE org_id = $1
	ORDER BY name, customer_id`;

export const ORDER_FORM_PRODUCTS = `SELECT product_id, name, unit_price::text AS unit_price
	FROM public.products
	WHERE org_id = $1
	ORDER BY name, product_id`;

/** Current customers and catalog prices for the signed-in company's order form. */
export async function getOrderFormOptions(
	client: Pick<Client, "query">,
	orgId: string,
): Promise<OrderFormOptionsResult> {
	const customers = await client.query(ORDER_FORM_CUSTOMERS, [orgId]);
	const products = await client.query(ORDER_FORM_PRODUCTS, [orgId]);
	return {
		customers: customers.rows as OrderFormCustomer[],
		products: products.rows as OrderFormProduct[],
	};
}

export const GET_ORDER_SELECT = `SELECT
	o.order_id,
	o.ordered_at::text AS ordered_at,
	o.customer_id,
	c.name AS customer_name,
	c.email AS customer_email,
	COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS total,
	COALESCE(SUM(oi.quantity), 0)::int AS units
FROM public.orders o
JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1 AND o.order_id = $2
GROUP BY o.org_id, o.order_id, o.ordered_at, o.customer_id, c.name, c.email`;

/** One order with its items for the current company, or null when absent. */
export async function getOrderById(
	client: Pick<Client, "query">,
	orgId: string,
	orderId: string,
): Promise<OrderRow | null> {
	const orderResult = await client.query(GET_ORDER_SELECT, [orgId, orderId]);
	const row = orderResult.rows[0] as
		| Omit<OrderRow, "items">
		| undefined;
	if (!row) return null;
	const itemsResult = await client.query(LIST_ORDERS_ITEMS, [orgId, [orderId]]);
	const items = (
		itemsResult.rows as Array<OrderItemRow & { order_id: string }>
	).map(({ order_id: _orderId, ...item }) => item);
	return { ...row, items };
}

/**
 * Every business-data query in this file, exported for the query check.
 * Each one must include the company column (`org_id`) and every read/write
 * that selects or changes rows must filter on it.
 */
export const ORDER_QUERIES: Array<{ name: string; sql: string }> = [
	{ name: "list_orders.select", sql: LIST_ORDERS_SELECT },
	{ name: "list_orders.summary", sql: LIST_ORDERS_SUMMARY },
	{ name: "list_orders.items", sql: LIST_ORDERS_ITEMS },
	{ name: "get_order.select", sql: GET_ORDER_SELECT },
	{ name: "get_sales_summary.month", sql: SUMMARY_QUERIES.month },
	{ name: "get_sales_summary.product", sql: SUMMARY_QUERIES.product },
	{ name: "get_sales_summary.customer", sql: SUMMARY_QUERIES.customer },
	{ name: "create_order.customer", sql: CREATE_ORDER_CUSTOMER },
	{ name: "create_order.products", sql: CREATE_ORDER_PRODUCTS },
	{ name: "create_order.insert_order", sql: CREATE_ORDER_INSERT },
	{ name: "create_order.insert_item", sql: CREATE_ORDER_ITEM },
	{ name: "create_order.total", sql: CREATE_ORDER_TOTAL },
	{ name: "open_order_form.customers", sql: ORDER_FORM_CUSTOMERS },
	{ name: "open_order_form.products", sql: ORDER_FORM_PRODUCTS },
];
