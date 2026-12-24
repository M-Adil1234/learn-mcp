import { defineConfig } from "vitest/config";

try {
	process.loadEnvFile(".dev.vars");
} catch {
	// No .dev.vars; rely on the environment.
}

const sharedConnectorUrl =
	process.env.CONNECTOR_DATABASE_URL ?? process.env.NEON_CONNECTOR_URL;
const enterpriseConnectorUrl =
	process.env.CONNECTOR_ENTERPRISE_DATABASE_URL ??
	process.env.NEON_ENTERPRISE_CONNECTOR_URL;
if (
	!process.env.NEON_DATABASE_URL ||
	!sharedConnectorUrl ||
	!process.env.NEON_ENTERPRISE_DATABASE_URL ||
	!enterpriseConnectorUrl
) {
	throw new Error(
		"Database tests need real shared and enterprise Postgres databases. Set NEON_DATABASE_URL, NEON_CONNECTOR_URL, NEON_ENTERPRISE_DATABASE_URL and NEON_ENTERPRISE_CONNECTOR_URL, or run `npm test`, which creates throwaway Neon test databases for the run.",
	);
}
process.env.CONNECTOR_DATABASE_URL = sharedConnectorUrl;
process.env.CONNECTOR_ENTERPRISE_DATABASE_URL = enterpriseConnectorUrl;

export default defineConfig({
	test: {
		include: ["test-db/**/*.test.ts"],
		environment: "node",
		setupFiles: ["./test-db/setup.ts"],
		// Database tests share the Postgres databases, so run them in order in a
		// single worker rather than in parallel.
		fileParallelism: false,
		// Each check opens fresh Neon connections and can hit branch wake-up
		// latency; keep the per-test timeout generous so a slow start is not a fail.
		testTimeout: 120000,
		hookTimeout: 120000,
	},
});
