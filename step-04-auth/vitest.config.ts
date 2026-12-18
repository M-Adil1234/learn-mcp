import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// D1 migrations are applied by test/setup.ts so every test starts with the
// Better Auth schema in its isolated test database.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				// Test-only values. The deployed Worker gets BETTER_AUTH_SECRET
				// from `wrangler secret put`, and uses the production base URL.
				bindings: {
					BETTER_AUTH_SECRET:
						"test-only-secret-0123456789abcdef0123456789abcdef",
					BETTER_AUTH_URL: "https://example.com",
					TEST_MIGRATIONS: migrations,
				},
			},
		}),
	],
	test: {
		include: ["test/**/*.test.ts"],
		setupFiles: ["./test/setup.ts"],
		testTimeout: 20000,
		hookTimeout: 20000,
	},
});
