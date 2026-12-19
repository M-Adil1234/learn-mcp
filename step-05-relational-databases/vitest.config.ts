import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests must run against a real Postgres database, never a mock. `npm test`
// creates a throwaway Neon database for the run and sets NEON_DATABASE_URL;
// running this config alone reads the local .dev.vars instead.
try {
	process.loadEnvFile(".dev.vars");
} catch {
	// No .dev.vars; rely on the environment.
}

const neonUrl = process.env.NEON_DATABASE_URL;
if (!neonUrl) {
	throw new Error(
		"Tests need a real Postgres database. Set NEON_DATABASE_URL, or run `npm test`, which creates a throwaway Neon test database for the run.",
	);
}

// D1 migrations are applied by test/setup.ts so every test starts with the
// Better Auth schema in its isolated test database.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				// Test-only values. The deployed Worker gets BETTER_AUTH_SECRET
				// and NEON_DATABASE_URL from `wrangler secret put`, and uses the
				// production base URL.
				bindings: {
					BETTER_AUTH_SECRET:
						"test-only-secret-0123456789abcdef0123456789abcdef",
					BETTER_AUTH_URL: "https://example.com",
					NEON_DATABASE_URL: neonUrl,
					TEST_MIGRATIONS: migrations,
				},
			},
		}),
	],
	test: {
		include: ["test/**/*.test.ts"],
		setupFiles: ["./test/setup.ts"],
		testTimeout: 30000,
		hookTimeout: 30000,
	},
});
