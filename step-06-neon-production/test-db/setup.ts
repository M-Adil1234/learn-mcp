import { execFileSync } from "node:child_process";

if (!process.env.NEON_DATABASE_URL) {
	throw new Error("NEON_DATABASE_URL is required for the database tests.");
}
if (!process.env.CONNECTOR_DATABASE_URL) {
	throw new Error("CONNECTOR_DATABASE_URL is required for the database tests.");
}

// Apply the numbered SQL migrations once before the suite. The runner records
// what it applied, so this is a no-op when `npm test` already migrated the
// throwaway database.
execFileSync(process.execPath, ["scripts/migrate.mjs"], {
	env: process.env,
	stdio: "inherit",
});
