-- 010: Search by meaning with pgvector.
-- Policy passages and product descriptions live in the same Neon databases as
-- the rest of the business data, with the same forced row-level security.
-- Every key carries org_id, so company A can never address company B's rows
-- even before row-level security is applied.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE public.policy_documents (
	org_id text NOT NULL,
	document_id text NOT NULL CHECK (length(trim(document_id)) > 0 AND length(document_id) <= 100),
	title text NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 200),
	updated_at timestamptz NOT NULL DEFAULT now(),
	updated_by text NOT NULL CHECK (length(trim(updated_by)) > 0),
	PRIMARY KEY (org_id, document_id)
);

COMMENT ON TABLE public.policy_documents IS
	'One policy document per company: document_id is the stable citation name. Scoped by org_id with forced row-level security.';

CREATE TABLE public.policy_passages (
	org_id text NOT NULL,
	document_id text NOT NULL,
	line integer NOT NULL CHECK (line >= 1),
	content text NOT NULL CHECK (length(trim(content)) > 0),
	embedding vector(1024) NOT NULL,
	PRIMARY KEY (org_id, document_id, line),
	FOREIGN KEY (org_id, document_id)
		REFERENCES public.policy_documents (org_id, document_id)
		ON DELETE CASCADE
);

COMMENT ON TABLE public.policy_passages IS
	'One rule per row with its document, line number and 1,024-number bge-m3 embedding. Scoped by org_id with forced row-level security.';

-- Product descriptions: one plain sentence per sample product, written here so
-- every existing company and every seeded copy gets the same catalog text.
ALTER TABLE public.products
	ADD COLUMN description text NOT NULL DEFAULT '',
	ADD COLUMN description_embedding vector(1024);

UPDATE public.products
SET description = CASE name
	WHEN 'Starter Plan' THEN 'A basic subscription plan for small teams that need core sales tracking and simple reports.'
	WHEN 'Pro Plan' THEN 'A subscription plan for growing teams that adds more users, automations and advanced reporting.'
	WHEN 'Enterprise Plan' THEN 'A full subscription plan for large organizations that need unlimited scale, advanced security and priority support.'
	WHEN 'Analytics Add-on' THEN 'An optional add-on that adds deeper dashboards and custom sales analytics to any subscription plan.'
	WHEN 'Extra Storage 100GB' THEN 'An optional add-on that gives a team 100 extra gigabytes of secure cloud storage for files and backups.'
	WHEN 'API Overage Pack' THEN 'An optional add-on that lets a team send extra API requests beyond its monthly plan limit.'
	WHEN 'Onboarding Workshop' THEN 'A guided training workshop that helps a new team set up and start using the product.'
	WHEN 'Priority Support' THEN 'An optional service that gives a team faster responses from a dedicated support team.'
	ELSE description
END
WHERE name IN (
	'Starter Plan',
	'Pro Plan',
	'Enterprise Plan',
	'Analytics Add-on',
	'Extra Storage 100GB',
	'API Overage Pack',
	'Onboarding Workshop',
	'Priority Support'
);

-- Forced row-level security on the two new tables, exactly like every other
-- business table: the transaction-local company setting is required for both
-- reads (USING) and writes (WITH CHECK). A missing setting fails closed.
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.policy_documents;
CREATE POLICY tenant_isolation ON public.policy_documents FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.policy_passages;
CREATE POLICY tenant_isolation ON public.policy_passages FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read, insert and update documents, and read, insert,
-- update and delete passages (replacing a document deletes its old passages in
-- one transaction). It may never delete a document, truncate or change schema.
GRANT SELECT, INSERT, UPDATE ON public.policy_documents TO mcp_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_passages TO mcp_connector;
REVOKE ALL ON public.policy_documents, public.policy_passages FROM PUBLIC;
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM PUBLIC, mcp_connector;
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM CURRENT_USER;

-- HNSW index for cosine nearest-neighbour search on policy passages. At a few
-- dozen rows the planner still chooses a sequential scan; the index earns its
-- keep as the passages table grows (see NOTES.md).
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
	ON public.policy_passages
	USING hnsw (embedding vector_cosine_ops);
