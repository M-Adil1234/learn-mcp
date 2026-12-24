-- 005: Indexes for the tenant-scoped queries used by the tools.
CREATE INDEX staging_flat_sales_org_idx ON staging.flat_sales (org_id);
CREATE INDEX orders_org_ordered_at_idx ON public.orders (org_id, ordered_at);
CREATE INDEX order_items_org_product_idx ON public.order_items (org_id, product_id);
CREATE INDEX products_org_category_idx ON public.products (org_id, category_id);
CREATE INDEX customers_org_city_idx ON public.customers (org_id, city);
