import { deterministicEmbeddings, EMBEDDING_MODEL, validateVectors } from "./embed";

export type EmbedEnv = {
	AI: {
		run(model: string, inputs: { text: string[] }): Promise<unknown>;
	};
	EMBED_DETERMINISTIC?: string;
};

/**
 * Embed texts with the real Workers AI model, or with the deterministic test
 * embedder when EMBED_DETERMINISTIC=1 (unit tests and CI).
 *
 * Every call validates the result loudly: each vector must have exactly 1,024
 * finite numbers, and there must be one vector per input text.
 */
export async function embedTexts(
	env: EmbedEnv,
	texts: string[],
): Promise<number[][]> {
	if (texts.length === 0) return [];
	if (String(env.EMBED_DETERMINISTIC ?? "") === "1") {
		return deterministicEmbeddings(texts);
	}
	const result = await env.AI.run(EMBEDDING_MODEL, { text: texts });
	const data = (result as { data?: unknown } | null)?.data;
	return validateVectors(data, texts.length);
}
