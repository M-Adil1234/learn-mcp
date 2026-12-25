import type { EmbedEnv } from "./embeddings";
import { embedTexts } from "./embeddings";
import { splitPolicyRules, type PolicyRule } from "./policy-rules";
import {
	MAX_POLICY_DOCUMENT_CHARS,
	MAX_POLICY_RULES,
	MAX_POLICY_RULE_CHARS,
	POLICY_ABSTAIN_MESSAGE,
	POLICY_ANSWER_MESSAGE,
	POLICY_TOP_K,
	PRODUCT_ANSWER_MESSAGE,
	PRODUCT_DEFAULT_LIMIT,
	PRODUCT_MAX_LIMIT,
	SIMILARITY_THRESHOLD,
} from "./retrieval-config";
import {
	POLICY_DOCUMENT_EXISTS_SQL,
	POLICY_DOCUMENT_UPSERT_SQL,
	POLICY_PASSAGE_INSERT_SQL,
	POLICY_PASSAGES_DELETE_SQL,
	POLICY_SEARCH_SQL,
	PRODUCT_SEARCH_SQL,
} from "./retrieval-sql";
import type { TenantContext } from "./tenant";
import { forTenant } from "./tenant-router";

/** A clear, user-facing validation error for an uploaded policy document. */
export class PolicyDocumentError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PolicyDocumentError";
	}
}

export type PolicyPassage = {
	document: string;
	line: number;
	content: string;
	similarity: number;
};

export type PolicySearchResult = {
	query: string;
	abstained: boolean;
	threshold: number;
	passages: PolicyPassage[];
	message: string;
};

export type ProductMatch = {
	product_id: string;
	name: string;
	description: string;
	unit_price: string;
	similarity: number;
	keyword_match: boolean;
};

export type ProductSearchResult = {
	query: string;
	products: ProductMatch[];
	count: number;
	message: string;
};

export type AddPolicyDocumentInput = {
	document_id: string;
	title?: string;
	content: string;
};

export type AddPolicyDocumentResult = {
	documentId: string;
	title: string;
	passagesStored: number;
	lines: number[];
	replacedExisting: boolean;
	updatedBy: string;
	note: string;
};

function vectorLiteral(vector: number[]): string {
	return JSON.stringify(vector);
}

function roundSimilarity(value: number): number {
	return Math.round(value * 10000) / 10000;
}

function asEmbedEnv(env: Env): EmbedEnv {
	return env as unknown as EmbedEnv;
}

/**
 * Search the signed-in company's policy passages by meaning.
 * The question is embedded with the same model as the passages, the three
 * nearest passages for this company are read inside the tenant transaction,
 * and anything below the similarity threshold is withheld. With no passage
 * above the threshold the result abstains instead of citing the closest wrong
 * rule.
 */
export async function searchSalesPolicy(
	env: Env,
	ctx: TenantContext,
	question: string,
): Promise<PolicySearchResult> {
	const query = question.trim();
	const vectors = await embedTexts(asEmbedEnv(env), [query]);
	const vector = vectors[0];
	if (!vector) {
		throw new Error("Embedding failed: no question vector was returned.");
	}

	const rows = await forTenant(ctx, async (client) => {
		const result = await client.query(POLICY_SEARCH_SQL, [
			ctx.orgId,
			vectorLiteral(vector),
			POLICY_TOP_K,
		]);
		return result.rows as Array<{
			document: string;
			line: number;
			content: string;
			similarity: number | string;
		}>;
	});

	const passages: PolicyPassage[] = [];
	for (const row of rows) {
		const similarity = Number(row.similarity);
		if (!Number.isFinite(similarity) || similarity < SIMILARITY_THRESHOLD) {
			continue;
		}
		passages.push({
			document: row.document,
			line: Number(row.line),
			content: row.content,
			similarity: roundSimilarity(similarity),
		});
	}
	passages.sort((left, right) => right.similarity - left.similarity);

	if (passages.length === 0) {
		return {
			query,
			abstained: true,
			threshold: SIMILARITY_THRESHOLD,
			passages: [],
			message: POLICY_ABSTAIN_MESSAGE,
		};
	}
	return {
		query,
		abstained: false,
		threshold: SIMILARITY_THRESHOLD,
		passages: passages.slice(0, POLICY_TOP_K),
		message: POLICY_ANSWER_MESSAGE,
	};
}

/** Words or codes in the question that could be a product id. */
export function keywordTerms(query: string): string[] {
	const terms = new Set<string>();
	for (const match of query.toLowerCase().matchAll(/[a-z0-9][a-z0-9_-]{2,}/g)) {
		terms.add(match[0]);
	}
	return [...terms];
}

/**
 * Find products of the signed-in company by meaning from their descriptions.
 * The same tenant transaction and RLS apply; a product id typed in the
 * question counts as an exact keyword match and ranks that product first.
 */
export async function findProducts(
	env: Env,
	ctx: TenantContext,
	query: string,
	limit = PRODUCT_DEFAULT_LIMIT,
): Promise<ProductSearchResult> {
	const trimmed = query.trim();
	const requested = Math.min(Math.max(Math.trunc(limit), 1), PRODUCT_MAX_LIMIT);
	const vectors = await embedTexts(asEmbedEnv(env), [trimmed]);
	const vector = vectors[0];
	if (!vector) {
		throw new Error("Embedding failed: no question vector was returned.");
	}
	const terms = keywordTerms(trimmed);

	const rows = await forTenant(ctx, async (client) => {
		const result = await client.query(PRODUCT_SEARCH_SQL, [
			ctx.orgId,
			vectorLiteral(vector),
			requested,
			terms,
		]);
		return result.rows as Array<{
			product_id: string;
			name: string;
			description: string;
			unit_price: string;
			similarity: number | string;
			keyword_match: boolean;
		}>;
	});

	const products: ProductMatch[] = rows.map((row) => ({
		product_id: row.product_id,
		name: row.name,
		description: row.description,
		unit_price: row.unit_price,
		similarity: roundSimilarity(Number(row.similarity)),
		keyword_match: Boolean(row.keyword_match),
	}));
	return {
		query: trimmed,
		products,
		count: products.length,
		message:
			products.length === 0
				? "No products with a searchable description were found for this company. Do not invent products."
				: PRODUCT_ANSWER_MESSAGE,
	};
}

/**
 * Validate an uploaded document before anything is embedded or written.
 * Documents over the size limits, with no numbered rules, or with an
 * over-long rule get a clear PolicyDocumentError.
 */
export function parsePolicyDocument(input: AddPolicyDocumentInput): {
	documentId: string;
	title: string;
	rules: PolicyRule[];
} {
	const { document_id: documentId, content } = input;
	if (content.length > MAX_POLICY_DOCUMENT_CHARS) {
		throw new PolicyDocumentError(
			`Document is too large: ${content.length} characters. The limit is ${MAX_POLICY_DOCUMENT_CHARS} characters.`,
		);
	}
	const rules = splitPolicyRules(content);
	if (rules.length === 0) {
		throw new PolicyDocumentError(
			"Document has no numbered rules. Put each rule on its own line starting with '1. ', '2. ', and so on.",
		);
	}
	if (rules.length > MAX_POLICY_RULES) {
		throw new PolicyDocumentError(
			`Document has too many rules (${rules.length}). The limit is ${MAX_POLICY_RULES} rules.`,
		);
	}
	const overlong = rules.find((rule) => rule.content.length > MAX_POLICY_RULE_CHARS);
	if (overlong) {
		throw new PolicyDocumentError(
			`The rule on line ${overlong.line} is too long (${overlong.content.length} characters). Keep each rule to ${MAX_POLICY_RULE_CHARS} characters or fewer.`,
		);
	}
	const title = input.title?.trim() || documentId;
	if (title.length > 200) {
		throw new PolicyDocumentError(
			"Title is too long. Keep it to 200 characters or fewer.",
		);
	}
	return { documentId, title, rules };
}

/**
 * Add or replace one policy document for the signed-in company. Rules are
 * embedded first (outside the transaction), then the document row is upserted,
 * its old passages are deleted and its new passages inserted in a single
 * transaction, so a failure leaves the previous version untouched.
 */
export async function addPolicyDocument(
	env: Env,
	ctx: TenantContext,
	input: AddPolicyDocumentInput,
): Promise<AddPolicyDocumentResult> {
	const { documentId, title, rules } = parsePolicyDocument(input);
	const vectors = await embedTexts(
		asEmbedEnv(env),
		rules.map((rule) => rule.content),
	);
	if (vectors.length !== rules.length) {
		throw new Error("Embedding failed: not every rule got a vector.");
	}

	const { replacedExisting } = await forTenant(ctx, async (client) => {
		const existing = await client.query(POLICY_DOCUMENT_EXISTS_SQL, [
			ctx.orgId,
			documentId,
		]);
		const replaced = (existing.rowCount ?? existing.rows.length) > 0;
		await client.query(POLICY_DOCUMENT_UPSERT_SQL, [
			ctx.orgId,
			documentId,
			title,
			ctx.userId,
		]);
		await client.query(POLICY_PASSAGES_DELETE_SQL, [ctx.orgId, documentId]);
		for (let index = 0; index < rules.length; index += 1) {
			const rule = rules[index]!;
			const vector = vectors[index]!;
			await client.query(POLICY_PASSAGE_INSERT_SQL, [
				ctx.orgId,
				documentId,
				rule.line,
				rule.content,
				vectorLiteral(vector),
			]);
		}
		return { replacedExisting: replaced };
	});

	return {
		documentId,
		title,
		passagesStored: rules.length,
		lines: rules.map((rule) => rule.line),
		replacedExisting,
		updatedBy: ctx.userId,
		note: "The document's rules were embedded and saved for this company. Any previous version of this document was replaced.",
	};
}
