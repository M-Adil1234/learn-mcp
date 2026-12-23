-- 008: Indexes for cursor pagination and the summary tool.
CREATE INDEX IF NOT EXISTS orders_org_ordered_at_order_idx
	ON public.orders (org_id, ordered_at DESC, order_id DESC);
CREATE INDEX IF NOT EXISTS order_items_org_order_idx
	ON public.order_items (org_id, order_id);
CREATE INDEX IF NOT EXISTS orders_org_customer_idx
	ON public.orders (org_id, customer_id);
CREATE INDEX IF NOT EXISTS products_org_name_idx
	ON public.products (org_id, name);
