/**
 * Embedding helpers shared by the Worker, the eval script and Node tests.
 *
 * Passages and questions must be embedded with the same model: cosine
 * similarity compares directions in one model's vector space, so vectors from
 * two different models are not comparable even when both have 1,024 numbers.
 *
 * The test embedder is deterministic and offline: a hashed bag of stemmed words
 * plus a fixed anchor dimension. It is selected by EMBED_DETERMINISTIC=1 so
 * unit tests and CI need no network. The real Workers AI binding
 * (@cf/baai/bge-m3) is used everywhere else.
 */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

const ANCHOR_INDEX = EMBEDDING_DIMENSIONS - 1;
// The anchor lifts the cosine similarity of every pair into a band near the
// real model's range while leaving room for shared words to separate passages.
const ANCHOR_WEIGHT = 2;

const STOP_WORDS = new Set([
	"a",
	"about",
	"after",
	"all",
	"also",
	"am",
	"an",
	"and",
	"any",
	"are",
	"as",
	"at",
	"be",
	"because",
	"been",
	"before",
	"being",
	"between",
	"both",
	"bring",
	"bringing",
	"but",
	"by",
	"can",
	"could",
	"did",
	"do",
	"does",
	"doing",
	"during",
	"each",
	"few",
	"for",
	"from",
	"get",
	"gets",
	"getting",
	"give",
	"given",
	"had",
	"happen",
	"happens",
	"has",
	"have",
	"having",
	"he",
	"her",
	"here",
	"hers",
	"him",
	"his",
	"how",
	"i",
	"if",
	"in",
	"into",
	"is",
	"it",
	"its",
	"just",
	"like",
	"long",
	"many",
	"may",
	"me",
	"more",
	"most",
	"much",
	"must",
	"my",
	"need",
	"no",
	"nor",
	"not",
	"now",
	"of",
	"on",
	"once",
	"only",
	"or",
	"other",
	"our",
	"ours",
	"out",
	"over",
	"own",
	"please",
	"same",
	"she",
	"should",
	"so",
	"some",
	"such",
	"tell",
	"than",
	"that",
	"the",
	"their",
	"theirs",
	"them",
	"then",
	"there",
	"these",
	"they",
	"this",
	"those",
	"through",
	"to",
	"too",
	"under",
	"until",
	"up",
	"us",
	"very",
	"want",
	"was",
	"we",
	"were",
	"what",
	"when",
	"where",
	"which",
	"while",
	"who",
	"whom",
	"why",
	"will",
	"with",
	"would",
	"you",
	"your",
	"yours",
]);

/** Fail loudly unless every vector has exactly 1,024 finite numbers. */
export function validateVectors(
	vectors: unknown,
	expectedCount?: number,
): number[][] {
	if (!Array.isArray(vectors)) {
		throw new Error(
			`Embedding failed: expected an array of vectors (${EMBEDDING_DIMENSIONS} numbers each).`,
		);
	}
	if (expectedCount !== undefined && vectors.length !== expectedCount) {
		throw new Error(
			`Embedding failed: expected ${expectedCount} vector(s), got ${vectors.length}.`,
		);
	}
	return vectors.map((candidate, index) => {
		if (!Array.isArray(candidate) || candidate.length !== EMBEDDING_DIMENSIONS) {
			const length = Array.isArray(candidate) ? candidate.length : 0;
			throw new Error(
				`Embedding failed: vector ${index + 1} has ${length} numbers, expected ${EMBEDDING_DIMENSIONS}.`,
			);
		}
		if (
			candidate.some(
				(value) => typeof value !== "number" || !Number.isFinite(value),
			)
		) {
			throw new Error(
				`Embedding failed: vector ${index + 1} contains a non-finite number.`,
			);
		}
		return candidate as number[];
	});
}

function normalizeToken(token: string): string {
	if (token.length > 4 && token.endsWith("ies")) {
		return `${token.slice(0, -3)}y`;
	}
	if (
		token.length > 4 &&
		/(ses|xes|zes|ches|shes)$/.test(token)
	) {
		return token.slice(0, -2);
	}
	if (
		token.length > 3 &&
		token.endsWith("s") &&
		!token.endsWith("ss") &&
		!token.endsWith("us")
	) {
		return token.slice(0, -1);
	}
	if (token.length > 4 && token.endsWith("ing")) {
		return token.slice(0, -3);
	}
	if (token.length > 4 && token.endsWith("ed")) {
		return token.slice(0, -2);
	}
	return token;
}

function tokenize(text: string): string[] {
	const tokens: string[] = [];
	for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
		if (!raw) continue;
		const token = normalizeToken(raw);
		if (!token || STOP_WORDS.has(token)) continue;
		tokens.push(token);
	}
	return tokens;
}

function hashToken(token: string): number {
	let hash = 2166136261;
	for (let index = 0; index < token.length; index += 1) {
		hash ^= token.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0) % ANCHOR_INDEX;
}

/** Offline, deterministic 1,024-number embedding for tests and CI. */
export function deterministicEmbedding(text: string): number[] {
	const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
	vector[ANCHOR_INDEX] = ANCHOR_WEIGHT;
	for (const token of tokenize(text)) {
		const bucket = hashToken(token);
		vector[bucket] = (vector[bucket] ?? 0) + 1;
	}
	return vector;
}

export function deterministicEmbeddings(texts: string[]): number[][] {
	return texts.map(deterministicEmbedding);
}
