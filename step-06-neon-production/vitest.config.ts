import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests must run against a real Postgres database, never a mock. `npm test`
// creates a throwaway Neon database for the run and sets NEON_DATABASE_URL
// (owner, for migrations/setup) and CONNECTOR_DATABASE_URL (the least-privilege
// role the Worker uses). Running this config alone reads the local .dev.vars.
try {
	process.loadEnvFile(".dev.vars");
} catch {
	// No .dev.vars; rely on the environment.
}

const ownerUrl = process.env.NEON_DATABASE_URL;
const connectorUrl =
	process.env.CONNECTOR_DATABASE_URL ?? process.env.NEON_CONNECTOR_URL;
if (!ownerUrl || !connectorUrl) {
	throw new Error(
		"Tests need a real Postgres database. Set NEON_DATABASE_URL and NEON_CONNECTOR_URL, or run `npm test`, which creates a throwaway Neon test database for the run.",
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
				// from a Worker secret and reaches Neon only through Hyperdrive.
				bindings: {
					BETTER_AUTH_SECRET:
						"test-only-secret-0123456789abcdef0123456789abcdef",
					BETTER_AUTH_URL: "https://example.com",
					NEON_DATABASE_URL: ownerUrl,
					TEST_MIGRATIONS: migrations,
				},
				// Local stand-in for the production Hyperdrive config: the Worker
				// connects as the least-privilege connector role, with RLS on.
				hyperdrives: {
					HYPERDRIVE: connectorUrl,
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
