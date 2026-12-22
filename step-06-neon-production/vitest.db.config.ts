import { defineConfig } from "vitest/config";

try {
	process.loadEnvFile(".dev.vars");
} catch {
	// No .dev.vars; rely on the environment.
}

const connectorUrl =
	process.env.CONNECTOR_DATABASE_URL ?? process.env.NEON_CONNECTOR_URL;
if (!process.env.NEON_DATABASE_URL || !connectorUrl) {
	throw new Error(
		"Database tests need a real Postgres database. Set NEON_DATABASE_URL and NEON_CONNECTOR_URL, or run `npm test`, which creates a throwaway Neon test database for the run.",
	);
}
process.env.CONNECTOR_DATABASE_URL = connectorUrl;

export default defineConfig({
	test: {
		include: ["test-db/**/*.test.ts"],
		environment: "node",
		setupFiles: ["./test-db/setup.ts"],
		// Database tests share one Postgres database, so run them in order in a
		// single worker rather than in parallel.
		fileParallelism: false,
		testTimeout: 60000,
		hookTimeout: 60000,
	},
});
