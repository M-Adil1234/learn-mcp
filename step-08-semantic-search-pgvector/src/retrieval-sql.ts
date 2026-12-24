/**
 * Every SQL statement used by semantic search and policy loading. Each one
 * carries org_id in its own SQL as well as relying on forced row-level
 * security, so the query check can inspect them.
 */
export const POLICY_SEARCH_SQL = `
	SELECT document_id AS document,
	       line,
	       content,
	       (1 - (embedding <=> $2::vector))::float8 AS similarity
	FROM public.policy_passages
	WHERE org_id = $1
	ORDER BY embedding <=> $2::vector
	LIMIT $3`;

// Hybrid product search: meaning (cosine distance) ranks the results, and an
// exact product_id token match in the question (for example a product code)
// lifts that product first. The product-code eval showed meaning alone missed
// codes and hybrid fixed it without hurting meaning searches (see NOTES.md).
export const PRODUCT_SEARCH_SQL = `
	SELECT product_id,
	       name,
	       description,
	       unit_price::text AS unit_price,
	       (1 - (description_embedding <=> $2::vector))::float8 AS similarity,
	       (lower(product_id) = ANY($4::text[])) AS keyword_match
	FROM public.products
	WHERE org_id = $1
	  AND description <> ''
	  AND description_embedding IS NOT NULL
	ORDER BY keyword_match DESC, description_embedding <=> $2::vector
	LIMIT $3`;

export const POLICY_DOCUMENT_EXISTS_SQL = `
	SELECT 1 AS present
	FROM public.policy_documents
	WHERE org_id = $1 AND document_id = $2`;

export const POLICY_DOCUMENT_UPSERT_SQL = `
	INSERT INTO public.policy_documents (org_id, document_id, title, updated_at, updated_by)
	VALUES ($1, $2, $3, now(), $4)
	ON CONFLICT (org_id, document_id) DO UPDATE
	SET title = EXCLUDED.title,
	    updated_at = now(),
	    updated_by = EXCLUDED.updated_by`;

export const POLICY_PASSAGES_DELETE_SQL = `
	DELETE FROM public.policy_passages
	WHERE org_id = $1 AND document_id = $2`;

export const POLICY_PASSAGE_INSERT_SQL = `
	INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
	VALUES ($1, $2, $3, $4, $5::vector)`;

export const RETRIEVAL_QUERIES: Array<{ name: string; sql: string }> = [
	{ name: "policy.search", sql: POLICY_SEARCH_SQL },
	{ name: "products.search", sql: PRODUCT_SEARCH_SQL },
	{ name: "policy.documentExists", sql: POLICY_DOCUMENT_EXISTS_SQL },
	{ name: "policy.documentUpsert", sql: POLICY_DOCUMENT_UPSERT_SQL },
	{ name: "policy.passagesDelete", sql: POLICY_PASSAGES_DELETE_SQL },
	{ name: "policy.passageInsert", sql: POLICY_PASSAGE_INSERT_SQL },
];
