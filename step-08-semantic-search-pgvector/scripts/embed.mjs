import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import {
	deterministicEmbeddings,
	EMBEDDING_MODEL,
	validateVectors,
} from "../src/embed.ts";
import { splitPolicyRules } from "../src/policy-rules.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const production = process.argv.includes("--production");
const offline = process.argv.includes("--deterministic");

// The token is read from .dev.vars (git-ignored) under the name
// WORKERS_AI_API_TOKEN, never CLOUDFLARE_API_TOKEN, so cf does not pick it up
// for deploys. Values are never printed.
try {
	process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
} catch {
	// No .dev.vars; rely on the environment.
}

const TARGET_ENV = {
	shared: production ? "NEON_PRODUCTION_DATABASE_URL" : "NEON_DATABASE_URL",
	enterprise: production
		? "NEON_PRODUCTION_ENTERPRISE_DATABASE_URL"
		: "NEON_ENTERPRISE_DATABASE_URL",
};

function titleFromFile(file) {
	return path
		.basename(file, ".md")
		.split(/[-_]+/)
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join(" ");
}

async function embedWithWorkersAi(texts) {
	const token = process.env.WORKERS_AI_API_TOKEN;
	const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
	if (!token || !accountId) {
		throw new Error(
			"Set WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in .dev.vars before running npm run embed.",
		);
	}
	const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
	const vectors = [];
	const batchSize = 32;
	for (let start = 0; start < texts.length; start += batchSize) {
		const batch = texts.slice(start, start + batchSize);
		let lastError = null;
		let data = null;
		for (let attempt = 1; attempt <= 3; attempt += 1) {
			try {
				const response = await fetch(url, {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({ text: batch }),
				});
				if (!response.ok) {
					throw new Error(
						`Workers AI returned HTTP ${response.status} for ${batch.length} text(s).`,
					);
				}
				const body = await response.json();
				if (!body?.success) {
					throw new Error(
						`Workers AI reported failure: ${JSON.stringify(body?.errors ?? [])}`,
					);
				}
				data = body?.result?.data;
				lastError = null;
				break;
			} catch (error) {
				lastError = error;
				if (attempt < 3) {
					await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
				}
			}
		}
		if (lastError) throw lastError;
		vectors.push(...validateVectors(data, batch.length));
	}
	return vectors;
}

async function embedTexts(texts) {
	if (texts.length === 0) return [];
	if (offline || String(process.env.EMBED_DETERMINISTIC ?? "") === "1") {
		return validateVectors(deterministicEmbeddings(texts), texts.length);
	}
	return embedWithWorkersAi(texts);
}

const manifest = JSON.parse(
	await readFile(path.join(root, "policies", "manifest.json"), "utf8"),
);
const companies = manifest.companies ?? [];

const usedTiers = new Set(companies.map((company) => company.tier));
for (const tier of usedTiers) {
	const envName = TARGET_ENV[tier];
	if (!envName) {
		throw new Error(`Unknown tier "${tier}" in policies/manifest.json.`);
	}
	if (!process.env[envName]) {
		throw new Error(
			`${envName} is required for the ${tier} policy database. Add it to step-08-semantic-search-pgvector/.dev.vars or the environment.`,
		);
	}
}

let totalPassages = 0;
let totalProducts = 0;
const connections = new Map();

async function connectionFor(tier) {
	if (!connections.has(tier)) {
		const client = new Client({ connectionString: process.env[TARGET_ENV[tier]] });
		client.on("error", () => {
			console.error(`Neon client error (${tier})`);
		});
		await client.connect();
		connections.set(tier, client);
	}
	return connections.get(tier);
}

try {
	for (const company of companies) {
		const { orgId, tier } = company;
		const directory = path.join(root, "policies", orgId);
		const files = (await readdir(directory))
			.filter((file) => file.endsWith(".md"))
			.sort();
		if (files.length === 0) {
			throw new Error(`No policy documents found for ${orgId} in ${directory}.`);
		}

		const documents = [];
		for (const file of files) {
			const content = await readFile(path.join(directory, file), "utf8");
			const rules = splitPolicyRules(content);
			if (rules.length === 0) {
				throw new Error(`${orgId}/${file} has no numbered rules to embed.`);
			}
			documents.push({
				documentId: file,
				title: titleFromFile(file),
				rules,
			});
		}

		const client = await connectionFor(tier);
		const productResult = await client.query(
			"SELECT product_id, description FROM public.products WHERE org_id = $1 AND description <> '' ORDER BY product_id",
			[orgId],
		);
		const products = productResult.rows;

		const texts = [
			...documents.flatMap((document) => document.rules.map((rule) => rule.content)),
			...products.map((product) => product.description),
		];
		const vectors = await embedTexts(texts);
		if (vectors.length !== texts.length) {
			throw new Error("Embedding failed: vector count does not match text count.");
		}
		let cursor = 0;

		await client.query("BEGIN");
		try {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

			for (const document of documents) {
				const ruleVectors = vectors.slice(cursor, cursor + document.rules.length);
				cursor += document.rules.length;
				await client.query(
					`INSERT INTO public.policy_documents (org_id, document_id, title, updated_at, updated_by)
					 VALUES ($1, $2, $3, now(), 'embed-script')
					 ON CONFLICT (org_id, document_id) DO UPDATE
					 SET title = EXCLUDED.title,
					     updated_at = now(),
					     updated_by = EXCLUDED.updated_by`,
					[orgId, document.documentId, document.title],
				);
				await client.query(
					"DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2",
					[orgId, document.documentId],
				);
				for (let index = 0; index < document.rules.length; index += 1) {
					const rule = document.rules[index];
					const vector = ruleVectors[index];
					await client.query(
						`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
						 VALUES ($1, $2, $3, $4, $5::vector)`,
						[orgId, document.documentId, rule.line, rule.content, JSON.stringify(vector)],
					);
				}
				totalPassages += document.rules.length;
				console.log(
					`[${orgId}] ${document.documentId}: ${document.rules.length} passage(s) embedded`,
				);
			}

			for (const product of products) {
				const vector = vectors[cursor];
				cursor += 1;
				await client.query(
					`UPDATE public.products
					 SET description_embedding = $3::vector
					 WHERE org_id = $1 AND product_id = $2`,
					[orgId, product.product_id, JSON.stringify(vector)],
				);
				totalProducts += 1;
			}
			if (products.length === 0) {
				console.log(
					`[${orgId}] no product rows found; seed the company before running embed to add product descriptions`,
				);
			} else {
				console.log(
					`[${orgId}] product descriptions embedded: ${products.length}`,
				);
			}
			await client.query("COMMIT");
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {});
			throw error;
		}
	}

	console.log(
		`Embedding complete (${offline || String(process.env.EMBED_DETERMINISTIC ?? "") === "1" ? "deterministic test embedder" : `${EMBEDDING_MODEL} via Workers AI`}): ${totalPassages} passage(s), ${totalProducts} product description(s), ${companies.length} company(ies).`,
	);
} finally {
	for (const client of connections.values()) {
		await client.end().catch(() => {});
	}
}
