/**
 * Retrieval settings shared by the MCP tools and the eval script, so the
 * measured threshold is the one the tools actually use.
 */
export const SIMILARITY_THRESHOLD = 0.6;
export const POLICY_TOP_K = 3;
export const PRODUCT_DEFAULT_LIMIT = 5;
export const PRODUCT_MAX_LIMIT = 10;

export const MAX_POLICY_DOCUMENT_CHARS = 20_000;
export const MAX_POLICY_RULES = 100;
export const MAX_POLICY_RULE_CHARS = 1_000;

export const POLICY_ABSTAIN_MESSAGE =
	"No policy passage was close enough to the question. Say plainly that the company's policies don't cover this, and do not guess or answer from general knowledge.";

export const POLICY_ANSWER_MESSAGE =
	"Answer using only these passages. Cite the document and line for every point, for example 'discount-policy.md line 1'. If the passages do not answer the question, say plainly that the policies don't cover it.";

export const PRODUCT_ANSWER_MESSAGE =
	"Ranked by meaning from the company's product descriptions. Recommend only products whose description fits what the user asked for, mention each product by name, and say plainly when nothing in the catalog fits.";

/** Cosine similarity of two equal-length vectors. */
export function cosineSimilarity(
	a: readonly number[],
	b: readonly number[],
): number {
	if (a.length !== b.length || a.length === 0) {
		throw new Error("Cosine similarity needs two vectors of the same length.");
	}
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let index = 0; index < a.length; index += 1) {
		const left = a[index] ?? 0;
		const right = b[index] ?? 0;
		dot += left * right;
		normA += left * left;
		normB += right * right;
	}
	if (normA === 0 || normB === 0) return 0;
	return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
