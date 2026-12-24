import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	deterministicEmbeddings,
	EMBEDDING_MODEL,
	validateVectors,
} from "../src/embed.ts";
import { splitPolicyRules } from "../src/policy-rules.ts";
import {
	cosineSimilarity,
	POLICY_TOP_K,
	SIMILARITY_THRESHOLD,
} from "../src/retrieval-config.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const deterministic =
	process.argv.includes("--deterministic") ||
	String(process.env.EMBED_DETERMINISTIC ?? "") === "1";

try {
	process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
} catch {
	// No .dev.vars; rely on the environment.
}

async function embedWithWorkersAi(texts) {
	const token = process.env.WORKERS_AI_API_TOKEN;
	const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
	if (!token || !accountId) {
		throw new Error(
			"Set WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in .dev.vars for the real-model eval, or run with EMBED_DETERMINISTIC=1.",
		);
	}
	const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
	const vectors = [];
	const batchSize = 32;
	for (let start = 0; start < texts.length; start += batchSize) {
		const batch = texts.slice(start, start + batchSize);
		const response = await fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ text: batch }),
		});
		if (!response.ok) {
			throw new Error(`Workers AI returned HTTP ${response.status}.`);
		}
		const body = await response.json();
		if (!body?.success) {
			throw new Error(
				`Workers AI reported failure: ${JSON.stringify(body?.errors ?? [])}`,
			);
		}
		vectors.push(...validateVectors(body?.result?.data, batch.length));
	}
	return vectors;
}

const evalSet = JSON.parse(
	await readFile(path.join(root, "evals", "retrieval.json"), "utf8"),
);
if (
	typeof evalSet.threshold === "number" &&
	evalSet.threshold !== SIMILARITY_THRESHOLD
) {
	throw new Error(
		`evals/retrieval.json threshold ${evalSet.threshold} does not match the tool threshold ${SIMILARITY_THRESHOLD}.`,
	);
}
const questions = evalSet.questions ?? [];
if (questions.length !== 12) {
	throw new Error(`Expected 12 eval questions, found ${questions.length}.`);
}

const manifest = JSON.parse(
	await readFile(path.join(root, "policies", "manifest.json"), "utf8"),
);
const passagesByCompany = new Map();
for (const company of manifest.companies ?? []) {
	const directory = path.join(root, "policies", company.orgId);
	const files = (await readdir(directory))
		.filter((file) => file.endsWith(".md"))
		.sort();
	const passages = [];
	for (const file of files) {
		const content = await readFile(path.join(directory, file), "utf8");
		for (const rule of splitPolicyRules(content)) {
			passages.push({ document: file, line: rule.line, content: rule.content });
		}
	}
	passagesByCompany.set(company.orgId, passages);
}

const companyOrder = [...passagesByCompany.keys()];
const passageTexts = companyOrder.flatMap((orgId) =>
	(passagesByCompany.get(orgId) ?? []).map((passage) => passage.content),
);
const allTexts = [...passageTexts, ...questions.map((question) => question.question)];
const allVectors = deterministic
	? validateVectors(deterministicEmbeddings(allTexts), allTexts.length)
	: await embedWithWorkersAi(allTexts);

let offset = 0;
const passageVectors = new Map();
for (const orgId of companyOrder) {
	const passages = passagesByCompany.get(orgId) ?? [];
	passageVectors.set(
		orgId,
		passages.map((passage) => ({
			...passage,
			vector: allVectors[offset++],
		})),
	);
}
const questionVectors = questions.map((question, index) => ({
	...question,
	vector: allVectors[offset + index],
}));

let foundInTop3 = 0;
let answerable = 0;
let correctAbstentions = 0;
let offTopic = 0;
console.log(
	`Retrieval eval with ${deterministic ? "deterministic test embedder" : EMBEDDING_MODEL} | threshold ${SIMILARITY_THRESHOLD} | top ${POLICY_TOP_K}`,
);

for (const entry of questionVectors) {
	const passages = passageVectors.get(entry.company);
	if (!passages) {
		throw new Error(`Unknown company in evals/retrieval.json: ${entry.company}`);
	}
	const scored = passages
		.map((passage) => ({
			document: passage.document,
			line: passage.line,
			similarity: cosineSimilarity(entry.vector, passage.vector),
		}))
		.sort((left, right) => right.similarity - left.similarity);
	const ranked = scored.slice(0, POLICY_TOP_K);
	const best = scored[0];
	const abstained = !best || best.similarity < SIMILARITY_THRESHOLD;
	const returned = abstained
		? []
		: ranked.filter((passage) => passage.similarity >= SIMILARITY_THRESHOLD);
	const expected = entry.expected;
	const wantsAbstain = expected === "abstain";
	let passed;
	let detail;
	if (wantsAbstain) {
		offTopic += 1;
		passed = abstained;
		if (passed) correctAbstentions += 1;
		detail = `abstained=${abstained}${best ? ` top=${best.document}:${best.line} ${best.similarity.toFixed(4)}` : ""}`;
	} else {
		answerable += 1;
		passed = returned.some(
			(passage) =>
				passage.document === expected.document && passage.line === expected.line,
		);
		if (passed) foundInTop3 += 1;
		detail = `top3=${returned
			.map(
				(passage) =>
					`${passage.document}:${passage.line} (${passage.similarity.toFixed(4)})`,
			)
			.join(", ") || "none (would abstain)"}`;
	}
	console.log(
		`${passed ? "PASS" : "FAIL"} ${entry.id} [${entry.company}] expected=${wantsAbstain ? "abstain" : `${expected.document}:${expected.line}`} ${detail}`,
	);
}

const minFound = evalSet.minimums?.foundInTop3 ?? answerable;
const minAbstentions = evalSet.minimums?.correctAbstentions ?? offTopic;
console.log("");
console.log(`Found in top 3: ${foundInTop3}/${answerable} (minimum ${minFound})`);
console.log(
	`Correct abstentions: ${correctAbstentions}/${offTopic} (minimum ${minAbstentions})`,
);
console.log(
	`Mode: ${deterministic ? "deterministic test embedder" : "real Workers AI bge-m3"} | threshold: ${SIMILARITY_THRESHOLD}`,
);

if (foundInTop3 < minFound || correctAbstentions < minAbstentions) {
	console.error("Retrieval eval below minimum: failing.");
	process.exit(1);
}
console.log("Retrieval eval passed.");
