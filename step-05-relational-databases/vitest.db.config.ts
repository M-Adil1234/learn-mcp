import { defineConfig } from "vitest/config";

try {
	process.loadEnvFile(".dev.vars");
} catch {
	// No .dev.vars; rely on the environment.
}

if (!process.env.NEON_DATABASE_URL) {
	throw new Error(
		"Database tests need a real Postgres database. Set NEON_DATABASE_URL, or run `npm test`, which creates a throwaway Neon test database for the run.",
	);
}

export default defineConfig({
	test: {
		include: ["test-db/**/*.test.ts"],
		environment: "node",
		setupFiles: ["./test-db/setup.ts"],
		// Database tests share one Postgres database, so run them in order in a
		// single worker rather than in parallel.
		fileParallelism: false,
		testTimeout: 30000,
		hookTimeout: 30000,
	},
});
