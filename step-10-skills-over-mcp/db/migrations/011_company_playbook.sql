-- 011: Per-company playbook settings for the Skills over MCP step.
-- One row per company, stored as plain data (sales target, product terms and
-- sign-off steps) with the same forced row-level security as every other
-- company table. The administrator writes it through update_company_playbook;
-- the server renders the row into the company's own company-playbook skill.
CREATE TABLE public.company_playbook (
	org_id text NOT NULL PRIMARY KEY,
	sales_target numeric(12, 2) NOT NULL DEFAULT 0
		CHECK (sales_target >= 0),
	product_terms text NOT NULL
		CHECK (char_length(btrim(product_terms)) BETWEEN 1 AND 500),
	signoff_steps text NOT NULL
		CHECK (char_length(btrim(signoff_steps)) BETWEEN 1 AND 500),
	updated_at timestamptz NOT NULL DEFAULT now(),
	updated_by text NOT NULL
		CHECK (char_length(btrim(updated_by)) BETWEEN 1 AND 200)
);

COMMENT ON TABLE public.company_playbook IS
	'Per-company playbook data: monthly sales target, product terms and sign-off steps. Scoped by org_id with forced row-level security and rendered as quoted data in the company-playbook skill.';

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_playbook;
CREATE POLICY tenant_isolation ON public.company_playbook FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read and write only its current company's playbook, never
-- delete it, truncate it or change the schema.
GRANT SELECT, INSERT, UPDATE ON public.company_playbook TO mcp_connector;
REVOKE ALL ON public.company_playbook FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON public.company_playbook FROM PUBLIC, mcp_connector;
REVOKE TRUNCATE ON public.company_playbook FROM CURRENT_USER;

CREATE INDEX IF NOT EXISTS company_playbook_org_idx ON public.company_playbook (org_id);
