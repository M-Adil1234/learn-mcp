import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { deterministicEmbedding, EMBEDDING_DIMENSIONS, validateVectors } from "../src/embed";
import { embedTexts } from "../src/embeddings";
import { copyDemoCompany } from "../src/seed";
import {
	addMembership,
	authorizeAndExchange,
	callTool,
	createCaller,
	createOAuthClient,
	setTenantTier,
	signUp,
	type McpCaller,
} from "./helpers";

const testEnv = env as unknown as {
	NEON_DATABASE_URL: string;
	NEON_ENTERPRISE_DATABASE_URL: string;
};
const sharedUrl = testEnv.NEON_DATABASE_URL;
const enterpriseUrl = testEnv.NEON_ENTERPRISE_DATABASE_URL;

async function withOwner<T>(
	databaseUrl: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const client = new Client({ connectionString: databaseUrl });
	client.on("error", () => {});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		await client.end().catch(() => {});
	}
}

async function seedCompany(databaseUrl: string, orgId: string) {
	return withOwner(databaseUrl, (client) => copyDemoCompany(client, orgId));
}

async function ownerQuery<T>(
	databaseUrl: string,
	sql: string,
	values: unknown[] = [],
): Promise<T[]> {
	return withOwner(databaseUrl, async (client) => {
		const result = await client.query(sql, values);
		return result.rows as T[];
	});
}

type SeedDocument = {
	documentId: string;
	title?: string;
	rules: string[];
};

/**
 * Seed policy documents and passages and embed the seeded product descriptions
 * with the same deterministic embedder the test Worker uses. Runs as the owner
 * in a tenant transaction so forced row-level security is satisfied.
 */
async function seedRetrieval(
	databaseUrl: string,
	orgId: string,
	documents: SeedDocument[],
) {
	await withOwner(databaseUrl, async (client) => {
		await client.query("BEGIN");
		try {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
			await client.query("DELETE FROM public.policy_documents WHERE org_id = $1", [orgId]);
			for (const document of documents) {
				await client.query(
					`INSERT INTO public.policy_documents (org_id, document_id, title, updated_by)
					 VALUES ($1, $2, $3, 'test-seed')`,
					[orgId, document.documentId, document.title ?? document.documentId],
				);
				for (let index = 0; index < document.rules.length; index += 1) {
					const content = document.rules[index]!;
					await client.query(
						`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
						 VALUES ($1, $2, $3, $4, $5::vector)`,
						[
							orgId,
							document.documentId,
							index + 1,
							content,
							JSON.stringify(deterministicEmbedding(content)),
						],
					);
				}
			}
			const products = await client.query(
				`SELECT product_id, description FROM public.products
				 WHERE org_id = $1 AND description <> ''`,
				[orgId],
			);
			for (const product of products.rows as Array<{
				product_id: string;
				description: string;
			}>) {
				await client.query(
					`UPDATE public.products SET description_embedding = $3::vector
					 WHERE org_id = $1 AND product_id = $2`,
					[
						orgId,
						product.product_id,
						JSON.stringify(deterministicEmbedding(product.description)),
					],
				);
			}
			await client.query("COMMIT");
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {});
			throw error;
		}
	});
}

async function memberCallerForCompany(orgId: string): Promise<McpCaller> {
	const user = await signUp(
		`member-${crypto.randomUUID()}@example.com`,
		"Member User",
	);
	await addMembership(orgId, user.userId, "member");
	await env.AUTH_DB.prepare(
		"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
	)
		.bind(orgId, user.userId)
		.run();
	const client = await createOAuthClient(user.browser);
	const tokens = await authorizeAndExchange({
		client,
		user,
		browser: user.browser,
	});
	expect(tokens.claims.orgId).toBe(orgId);
	return { token: tokens.accessToken, userId: user.userId, orgId };
}

const DISCOUNT_QUESTION =
	"How much discount can a sales representative offer a new customer on their first annual subscription?";
const DEMO_DISCOUNT =
	"Sales representatives may offer new customers a discount of up to 20% on their first annual subscription.";
const ENTERPRISE_DISCOUNT =
	"Sales representatives may offer new customers a discount of up to 10% on their first annual subscription.";
const BOB_ONLY_DISCOUNT =
	"Sales representatives may offer new customers a discount of up to 5% on their first annual subscription.";
const BOB_SECRET =
	"Secret zebra rule gives unlimited free samples to every visitor.";

describe("embedding validation", () => {
	it("accepts only 1,024 finite numbers per vector", async () => {
		const good = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1);
		expect(validateVectors([good], 1)).toHaveLength(1);
		expect(() => validateVectors([[0.1, 0.2]], 1)).toThrow(/1024/);
		expect(() => validateVectors([new Array(EMBEDDING_DIMENSIONS).fill(Number.NaN)])).toThrow(
			/non-finite/,
		);
		expect(() => validateVectors({ data: [good] })).toThrow(/array of vectors/);
		expect(() => validateVectors([good, good], 1)).toThrow(/expected 1 vector/);
	});

	it("calls bge-m3 and fails loudly when the binding returns the wrong size", async () => {
		let calledModel = "";
		let calledInput: unknown;
		const good = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.25);
		const ok = await embedTexts(
			{
				AI: {
					run: async (model, inputs) => {
						calledModel = model;
						calledInput = inputs;
						return { data: [good] };
					},
				},
			},
			["hello"],
		);
		expect(calledModel).toBe("@cf/baai/bge-m3");
		expect(calledInput).toEqual({ text: ["hello"] });
		expect(ok[0]).toHaveLength(EMBEDDING_DIMENSIONS);
		await expect(
			embedTexts(
				{ AI: { run: async () => ({ data: [[1, 2, 3]] }) } },
				["hello"],
			),
		).rejects.toThrow(/1024/);
	});
});

describe("search_sales_policy", () => {
	it("cites the caller's own passage, abstains off-topic and never shows another company's passage", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(sharedUrl, alice.caller.orgId);
		await seedCompany(sharedUrl, bob.caller.orgId);
		await seedRetrieval(sharedUrl, alice.caller.orgId, [
			{ documentId: "discount-policy.md", title: "Discount Policy", rules: [DEMO_DISCOUNT] },
		]);
		await seedRetrieval(sharedUrl, bob.caller.orgId, [
			{ documentId: "discount-policy.md", title: "Discount Policy", rules: [BOB_ONLY_DISCOUNT] },
			{ documentId: "secret-policy.md", title: "Secret Policy", rules: [BOB_SECRET] },
		]);

		// The same question returns each company's own rule.
		const aliceAnswer = await callTool(alice.caller, "search_sales_policy", {
			question: DISCOUNT_QUESTION,
		});
		expect(aliceAnswer?.isError).toBeUndefined();
		const aliceResult = aliceAnswer?.structuredContent as {
			abstained: boolean;
			passages: Array<{ document: string; line: number; content: string; similarity: number }>;
			message: string;
		};
		expect(aliceResult.abstained).toBe(false);
		expect(aliceResult.passages.length).toBeGreaterThan(0);
		expect(aliceResult.passages.length).toBeLessThanOrEqual(3);
		expect(aliceResult.passages[0]).toMatchObject({
			document: "discount-policy.md",
			line: 1,
		});
		expect(aliceResult.passages[0]?.content).toContain("20%");
		expect(aliceResult.passages[0]?.similarity).toBeGreaterThanOrEqual(0.6);
		expect(aliceResult.message).toMatch(/cite/i);
		expect(aliceAnswer?.content?.[0]?.text).toContain("discount-policy.md line 1");
		expect(JSON.stringify(aliceAnswer)).not.toContain("5%");
		expect(JSON.stringify(aliceAnswer)).not.toContain("Secret zebra");

		const bobAnswer = await callTool(bob.caller, "search_sales_policy", {
			question: DISCOUNT_QUESTION,
		});
		expect(bobAnswer?.isError).toBeUndefined();
		expect(JSON.stringify(bobAnswer?.structuredContent)).toContain("5%");
		expect(JSON.stringify(bobAnswer?.structuredContent)).not.toContain("20%");
		expect(JSON.stringify(bobAnswer?.structuredContent)).not.toContain(BOB_SECRET);

		// A question copied from Bob's secret rule only matches in Bob's company.
		const aliceSecret = await callTool(alice.caller, "search_sales_policy", {
			question: BOB_SECRET,
		});
		expect(aliceSecret?.isError).toBeUndefined();
		const secretResult = aliceSecret?.structuredContent as {
			abstained: boolean;
			passages: unknown[];
			message: string;
		};
		expect(secretResult.abstained).toBe(true);
		expect(secretResult.passages).toEqual([]);
		expect(secretResult.message).toMatch(/don't cover/i);
		expect(secretResult.message).toMatch(/do not guess/i);
		expect(aliceSecret?.content?.[0]?.text).toContain("No policy passage was close enough");
		expect(JSON.stringify(aliceSecret)).not.toContain("secret-policy.md");

		const bobSecret = await callTool(bob.caller, "search_sales_policy", {
			question: BOB_SECRET,
		});
		expect(bobSecret?.isError).toBeUndefined();
		expect(bobSecret?.structuredContent?.abstained).toBe(false);
		expect(JSON.stringify(bobSecret?.structuredContent)).toContain("Secret zebra");

		// An off-topic question abstains instead of citing the nearest wrong rule.
		const offTopic = await callTool(alice.caller, "search_sales_policy", {
			question: "What is the company policy on bringing pets into the office?",
		});
		expect(offTopic?.isError).toBeUndefined();
		expect(offTopic?.structuredContent).toMatchObject({
			abstained: true,
			passages: [],
		});
		expect(offTopic?.content?.[0]?.text).toMatch(/don't cover/i);
	});

	it("searches the dedicated enterprise database and returns that company's own rule", async () => {
		const alice = await createCaller();
		const carol = await createCaller();
		await setTenantTier(carol.caller.orgId, "enterprise");
		await seedCompany(sharedUrl, alice.caller.orgId);
		await seedCompany(enterpriseUrl, carol.caller.orgId);
		await seedRetrieval(sharedUrl, alice.caller.orgId, [
			{ documentId: "discount-policy.md", rules: [DEMO_DISCOUNT] },
		]);
		await seedRetrieval(enterpriseUrl, carol.caller.orgId, [
			{ documentId: "discount-policy.md", rules: [ENTERPRISE_DISCOUNT] },
		]);

		const aliceAnswer = await callTool(alice.caller, "search_sales_policy", {
			question: DISCOUNT_QUESTION,
		});
		const carolAnswer = await callTool(carol.caller, "search_sales_policy", {
			question: DISCOUNT_QUESTION,
		});
		expect(aliceAnswer?.structuredContent?.abstained).toBe(false);
		expect(carolAnswer?.structuredContent?.abstained).toBe(false);
		const aliceContent = (aliceAnswer?.structuredContent as {
			passages: Array<{ content: string }>;
		}).passages[0]?.content;
		const carolContent = (carolAnswer?.structuredContent as {
			passages: Array<{ content: string }>;
		}).passages[0]?.content;
		expect(aliceContent).toContain("20%");
		expect(carolContent).toContain("10%");
		expect(JSON.stringify(carolAnswer)).not.toContain("20%");
		expect(JSON.stringify(aliceAnswer)).not.toContain("10%");
	});
});

describe("find_products", () => {
	it("ranks products by meaning, honors exact product ids and is scoped to the company", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		await seedCompany(sharedUrl, alice.caller.orgId);
		await seedCompany(sharedUrl, bob.caller.orgId);
		await seedRetrieval(sharedUrl, alice.caller.orgId, []);
		await seedRetrieval(sharedUrl, bob.caller.orgId, []);

		const meaning = await callTool(alice.caller, "find_products", {
			need: "extra cloud storage for backups",
		});
		expect(meaning?.isError).toBeUndefined();
		const meaningResult = meaning?.structuredContent as {
			products: Array<{
				product_id: string;
				name: string;
				description: string;
				unit_price: string;
				similarity: number;
				keyword_match: boolean;
			}>;
			count: number;
			message: string;
		};
		expect(meaningResult.count).toBeGreaterThan(0);
		expect(meaningResult.products[0]?.name).toBe("Extra Storage 100GB");
		expect(meaningResult.products[0]?.description).toContain("storage");
		expect(meaningResult.products[0]?.keyword_match).toBe(false);
		expect(meaningResult.products[0]?.similarity).toBeGreaterThan(0);
		expect(meaning?.content?.[0]?.text).toContain("Extra Storage 100GB");
		expect(meaningResult.message).toMatch(/name/i);

		// An exact product code wins through keyword matching.
		const byCode = await callTool(alice.caller, "find_products", {
			need: "prd_499e46230cef",
			limit: 2,
		});
		expect(byCode?.isError).toBeUndefined();
		const codeResult = byCode?.structuredContent as typeof meaningResult;
		expect(codeResult.products).toHaveLength(2);
		expect(codeResult.products[0]).toMatchObject({
			product_id: "prd_499e46230cef",
			name: "Extra Storage 100GB",
			keyword_match: true,
		});

		// A company with no catalog gets no products and a clear no-invention note.
		const emptyOrg = await createCaller();
		const empty = await callTool(emptyOrg.caller, "find_products", {
			need: "anything for cold storage",
		});
		expect(empty?.isError).toBeUndefined();
		expect(empty?.structuredContent).toMatchObject({ products: [], count: 0 });
		expect(String(empty?.structuredContent?.message)).toMatch(/Do not invent products/i);

		// Give Bob a product only his company has (a unique product id, because
		// the sample catalog reuses the same product ids in every company).
		const bobProductId = "prd_bob_cold_freezer";
		const bobDescription = "A secure freezer that keeps vaccines cold for rural clinics.";
		await withOwner(sharedUrl, async (client) => {
			await client.query("BEGIN");
			try {
				await client.query("SELECT set_config('app.tenant_id', $1, true)", [bob.caller.orgId]);
				await client.query(
					`INSERT INTO public.products
					   (org_id, product_id, name, category_id, unit_price, description, description_embedding)
					 SELECT $1, $2, 'Vaccine Cold Freezer', category_id, 450.00, $3, $4::vector
					 FROM public.products WHERE org_id = $1 ORDER BY product_id LIMIT 1`,
					[
						bob.caller.orgId,
						bobProductId,
						bobDescription,
						JSON.stringify(deterministicEmbedding(bobDescription)),
					],
				);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK").catch(() => {});
				throw error;
			}
		});

		const aliceCold = await callTool(alice.caller, "find_products", {
			need: "freezer for keeping vaccines cold",
			limit: 10,
		});
		expect(aliceCold?.isError).toBeUndefined();
		expect(JSON.stringify(aliceCold?.structuredContent)).not.toContain("Vaccine Cold Freezer");
		expect(JSON.stringify(aliceCold?.structuredContent)).not.toContain(bobProductId);

		const bobCold = await callTool(bob.caller, "find_products", {
			need: "freezer for keeping vaccines cold",
		});
		expect(bobCold?.isError).toBeUndefined();
		expect((bobCold?.structuredContent?.products as Array<{ name: string }>)[0]?.name).toBe(
			"Vaccine Cold Freezer",
		);
	});
});

describe("add_policy_document", () => {
	it("is admin-only, gives clear errors, replaces in one transaction and is searchable", async () => {
		const alice = await createCaller();
		await seedCompany(sharedUrl, alice.caller.orgId);
		await seedRetrieval(sharedUrl, alice.caller.orgId, []);

		// A plain member gets a clear 403-style error and nothing is saved.
		const member = await memberCallerForCompany(alice.caller.orgId);
		const denied = await callTool(member, "add_policy_document", {
			document_id: "blocked.md",
			content: "1. This must never be saved.",
		});
		expect(denied?.isError).toBe(true);
		expect(denied?.content?.[0]?.text).toMatch(/^403 Forbidden:/);
		expect(denied?.content?.[0]?.text).toContain("only company admins");
		expect(denied?.structuredContent).toBeUndefined();
		expect(
			await ownerQuery(
				sharedUrl,
				"SELECT 1 FROM public.policy_documents WHERE org_id = $1 AND document_id = 'blocked.md'",
				[alice.caller.orgId],
			),
		).toEqual([]);

		// Admin adds a new document: one passage per numbered rule.
		const added = await callTool(alice.caller, "add_policy_document", {
			document_id: "returns-addendum.md",
			title: "Returns Addendum",
			content:
				"1. Returns require a receipt.\n2. Refunds arrive within 5 business days.",
		});
		expect(added?.isError, JSON.stringify(added)).toBeUndefined();
		expect(added?.structuredContent).toMatchObject({
			documentId: "returns-addendum.md",
			title: "Returns Addendum",
			passagesStored: 2,
			lines: [1, 2],
			replacedExisting: false,
			updatedBy: alice.caller.userId,
		});
		expect(added?.content?.[0]?.text).toContain("Returns Addendum");

		const search = await callTool(alice.caller, "search_sales_policy", {
			question: "Do returns require a receipt?",
		});
		expect(search?.isError).toBeUndefined();
		expect(JSON.stringify(search?.structuredContent)).toContain("returns-addendum.md");
		expect(JSON.stringify(search?.structuredContent)).toContain("Returns require a receipt.");

		// Replacing the same document deletes the old passages and saves the new ones.
		const replaced = await callTool(alice.caller, "add_policy_document", {
			document_id: "returns-addendum.md",
			title: "Returns Addendum Updated",
			content:
				"1. Returns require a receipt and a photo.\n2. Refunds arrive within 10 business days.\n3. No returns after 60 days.",
		});
		expect(replaced?.isError).toBeUndefined();
		expect(replaced?.structuredContent).toMatchObject({
			passagesStored: 3,
			lines: [1, 2, 3],
			replacedExisting: true,
		});
		const stored = await ownerQuery<{ line: number; content: string }>(
			sharedUrl,
			`SELECT line, content FROM public.policy_passages
			 WHERE org_id = $1 AND document_id = 'returns-addendum.md' ORDER BY line`,
			[alice.caller.orgId],
		);
		expect(stored).toEqual([
			{ line: 1, content: "Returns require a receipt and a photo." },
			{ line: 2, content: "Refunds arrive within 10 business days." },
			{ line: 3, content: "No returns after 60 days." },
		]);

		// Too large: a clear error before anything is embedded or saved.
		const tooLarge = await callTool(alice.caller, "add_policy_document", {
			document_id: "returns-addendum.md",
			content: `1. ${"a".repeat(20001)}`,
		});
		expect(tooLarge?.isError).toBe(true);
		expect(tooLarge?.content?.[0]?.text).toContain("Document is too large");
		expect(tooLarge?.content?.[0]?.text).toContain("20000");

		// No numbered rules: also a clear error, and the old version stays.
		const noRules = await callTool(alice.caller, "add_policy_document", {
			document_id: "returns-addendum.md",
			content: "Returns are handled case by case.",
		});
		expect(noRules?.isError).toBe(true);
		expect(noRules?.content?.[0]?.text).toContain("no numbered rules");
		expect(
			await ownerQuery(
				sharedUrl,
				`SELECT line FROM public.policy_passages
				 WHERE org_id = $1 AND document_id = 'returns-addendum.md' ORDER BY line`,
				[alice.caller.orgId],
			),
		).toEqual([{ line: 1 }, { line: 2 }, { line: 3 }]);

		// A failure in the middle of the replacement rolls everything back: the
		// old title and all old passages remain in place.
		const functionName = "test_fail_policy_passage_fn";
		const triggerName = "test_fail_policy_passage_trigger";
		await withOwner(sharedUrl, async (client) => {
			await client.query(
				`CREATE OR REPLACE FUNCTION public.${functionName}() RETURNS trigger
				 LANGUAGE plpgsql AS $$
				 BEGIN
				   IF NEW.content LIKE 'FAIL_TX%' THEN
				     RAISE EXCEPTION 'planted policy failure';
				   END IF;
				   RETURN NEW;
				 END
				 $$`,
			);
			await client.query(
				`DROP TRIGGER IF EXISTS ${triggerName} ON public.policy_passages`,
			);
			await client.query(
				`CREATE TRIGGER ${triggerName} BEFORE INSERT ON public.policy_passages
				 FOR EACH ROW EXECUTE FUNCTION public.${functionName}()`,
			);
		});
		try {
			const failed = await callTool(alice.caller, "add_policy_document", {
				document_id: "returns-addendum.md",
				title: "Should Not Survive",
				content:
					"1. This first rule would be inserted.\n2. FAIL_TX this second rule fails and rolls everything back.",
			});
			expect(failed?.isError).toBe(true);
			expect(failed?.content?.[0]?.text).toContain("could not be saved");
		} finally {
			await withOwner(sharedUrl, async (client) => {
				await client.query(
					`DROP TRIGGER IF EXISTS ${triggerName} ON public.policy_passages`,
				);
				await client.query(`DROP FUNCTION IF EXISTS public.${functionName}()`);
			});
		}
		expect(
			await ownerQuery(
				sharedUrl,
				`SELECT title FROM public.policy_documents
				 WHERE org_id = $1 AND document_id = 'returns-addendum.md'`,
				[alice.caller.orgId],
			),
		).toEqual([{ title: "Returns Addendum Updated" }]);
		expect(
			await ownerQuery(
				sharedUrl,
				`SELECT line FROM public.policy_passages
				 WHERE org_id = $1 AND document_id = 'returns-addendum.md' ORDER BY line`,
				[alice.caller.orgId],
			),
		).toEqual([{ line: 1 }, { line: 2 }, { line: 3 }]);
		const stillSearchable = await callTool(alice.caller, "search_sales_policy", {
			question: "Do returns require a receipt and a photo?",
		});
		expect(stillSearchable?.structuredContent?.abstained).toBe(false);
		expect(JSON.stringify(stillSearchable?.structuredContent)).toContain(
			"Returns require a receipt and a photo.",
		);
	});
});
