-- 009: Per-company settings.
-- One row per company, stored in Neon with the same forced row-level security
-- as every other company table, so a company can only read and write its own
-- settings even though every shared-tier company uses the same table. The
-- Worker caches the row in Workers KV under org:<orgId>:settings.
-- A company with no row yet gets the defaults below when the tool reads it.
CREATE TABLE public.company_settings (
	org_id text NOT NULL PRIMARY KEY,
	currency text NOT NULL DEFAULT 'USD'
		CHECK (currency ~ '^[A-Z]{3}$'),
	fiscal_year_start_month integer NOT NULL DEFAULT 1
		CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
	sales_threshold numeric(12, 2) NOT NULL DEFAULT 0
		CHECK (sales_threshold >= 0),
	updated_at timestamptz NOT NULL DEFAULT now(),
	updated_by text NOT NULL CHECK (length(trim(updated_by)) > 0)
);

COMMENT ON TABLE public.company_settings IS
	'Per-company currency, fiscal year start month and sales threshold. Scoped by org_id with forced row-level security.';

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_settings;
CREATE POLICY tenant_isolation ON public.company_settings FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read and write settings for its current tenant, never
-- delete them, truncate or change the schema.
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO mcp_connector;
REVOKE ALL ON public.company_settings FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON public.company_settings FROM PUBLIC, mcp_connector;
REVOKE TRUNCATE ON public.company_settings FROM CURRENT_USER;

CREATE INDEX IF NOT EXISTS company_settings_org_idx ON public.company_settings (org_id);
