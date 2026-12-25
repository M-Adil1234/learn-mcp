-- 006: Least-privilege connector role for the Worker.
-- Created here in SQL, not in the Neon console: a console/API-created role joins
-- neon_superuser and gets BYPASSRLS, which would skip every row-level security
-- policy. The password is set outside migrations (never committed).
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_connector') THEN
		CREATE ROLE mcp_connector LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
	END IF;
END
$$;

ALTER ROLE mcp_connector NOBYPASSRLS NOCREATEDB NOCREATEROLE;

DO $$
BEGIN
	EXECUTE format('GRANT CONNECT ON DATABASE %I TO mcp_connector', current_database());
END
$$;

GRANT USAGE ON SCHEMA public, staging TO mcp_connector;

-- The Worker may read and write business rows, but it cannot change the schema.
GRANT SELECT, INSERT, UPDATE, DELETE ON
	public.customers,
	public.categories,
	public.products,
	public.orders,
	public.order_items
TO mcp_connector;

-- Staging is read-only for the comparison tool.
GRANT SELECT ON staging.flat_sales, staging.sales_1nf TO mcp_connector;

-- The connector must never reach migration bookkeeping.
REVOKE ALL ON public.schema_migrations FROM mcp_connector, PUBLIC;
REVOKE CREATE ON SCHEMA public, staging FROM mcp_connector, PUBLIC;

-- Row-level security does not apply to TRUNCATE, so neither role gets it.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, mcp_connector;
DO $$
BEGIN
	EXECUTE format(
		'REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM %I',
		current_user
	);
END
$$;
