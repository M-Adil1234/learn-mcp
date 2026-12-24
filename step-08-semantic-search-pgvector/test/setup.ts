import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";

/**
 * Every test gets an isolated copy of the D1 and KV storage. Apply the auth
 * schema migrations to that fresh copy before the test runs.
 */
await applyD1Migrations(env.AUTH_DB, (
	env as unknown as { TEST_MIGRATIONS: D1Migration[] }
).TEST_MIGRATIONS);
