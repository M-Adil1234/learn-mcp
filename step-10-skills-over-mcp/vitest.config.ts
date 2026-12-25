import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests must run against real Postgres databases, never a mock. `npm test`
// creates throwaway Neon databases (one on the shared branch, one on the
// enterprise branch) and sets the owner/connector URLs for both. Running this
// config alone reads the local .dev.vars.
try {
	process.loadEnvFile(".dev.vars");
} catch {
	// No .dev.vars; rely on the environment.
}

const sharedOwnerUrl = process.env.NEON_DATABASE_URL;
const sharedConnectorUrl =
	process.env.CONNECTOR_DATABASE_URL ?? process.env.NEON_CONNECTOR_URL;
const enterpriseOwnerUrl = process.env.NEON_ENTERPRISE_DATABASE_URL;
const enterpriseConnectorUrl =
	process.env.CONNECTOR_ENTERPRISE_DATABASE_URL ??
	process.env.NEON_ENTERPRISE_CONNECTOR_URL;
if (
	!sharedOwnerUrl ||
	!sharedConnectorUrl ||
	!enterpriseOwnerUrl ||
	!enterpriseConnectorUrl
) {
	throw new Error(
		"Tests need real shared and enterprise Postgres databases. Set NEON_DATABASE_URL, NEON_CONNECTOR_URL, NEON_ENTERPRISE_DATABASE_URL and NEON_ENTERPRISE_CONNECTOR_URL, or run `npm test`, which creates throwaway Neon test databases for the run.",
	);
}
process.env.CONNECTOR_DATABASE_URL = sharedConnectorUrl;
process.env.NEON_ENTERPRISE_CONNECTOR_URL = enterpriseConnectorUrl;

// D1 migrations are applied by test/setup.ts so every test starts with the
// Better Auth schema and the tenant registry in its isolated test database.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			// CI and unit tests never call Cloudflare. The deterministic test
			// embedder is selected by EMBED_DETERMINISTIC, and the real Workers AI
			// binding is exercised only by `npm run embed` with a token.
			remoteBindings: false,
			miniflare: {
				// Test-only values. The deployed Worker gets BETTER_AUTH_SECRET
				// from a Worker secret and reaches Neon only through Hyperdrive.
				bindings: {
					BETTER_AUTH_SECRET:
						"test-only-secret-0123456789abcdef0123456789abcdef",
					BETTER_AUTH_URL: "https://example.com",
					NEON_DATABASE_URL: sharedOwnerUrl,
					NEON_ENTERPRISE_DATABASE_URL: enterpriseOwnerUrl,
					EMBED_DETERMINISTIC: "1",
					TEST_MIGRATIONS: migrations,
				},
				// Local stand-ins for the production Hyperdrive configs: the
				// Worker connects as the least-privilege connector role, with RLS.
				hyperdrives: {
					HYPERDRIVE: sharedConnectorUrl,
					HYPERDRIVE_ENTERPRISE: enterpriseConnectorUrl,
				},
			},
		}),
	],
	test: {
		include: ["test/**/*.test.ts"],
		setupFiles: ["./test/setup.ts"],
		testTimeout: 60000,
		hookTimeout: 60000,
	},
});
