-- 007: Row-level security on every business table, including staging.
-- ENABLE turns policies on; FORCE also applies them to the table owner unless
-- the role has BYPASSRLS. The policy applies to ALL roles (TO PUBLIC), uses the
-- transaction-local company setting, and has the same WITH CHECK so a write for
-- another company is refused. A missing setting returns null, so reads see no
-- rows and writes are refused (fail closed).
DO $$
DECLARE
	table_name text;
	business_tables text[] := ARRAY[
		'public.customers',
		'public.categories',
		'public.products',
		'public.orders',
		'public.order_items',
		'staging.flat_sales',
		'staging.sales_1nf'
	];
BEGIN
	FOREACH table_name IN ARRAY business_tables LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', table_name);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', table_name);
		EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', table_name);
		EXECUTE format(
			'CREATE POLICY tenant_isolation ON %s FOR ALL TO PUBLIC '
			|| 'USING (org_id = current_setting(''app.tenant_id'', true)) '
			|| 'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			table_name
		);
	END LOOP;
END
$$;
