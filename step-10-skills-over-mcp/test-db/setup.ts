import { execFileSync } from "node:child_process";

for (const name of [
	"NEON_DATABASE_URL",
	"CONNECTOR_DATABASE_URL",
	"NEON_ENTERPRISE_DATABASE_URL",
	"CONNECTOR_ENTERPRISE_DATABASE_URL",
]) {
	if (!process.env[name]) {
		throw new Error(`${name} is required for the database tests.`);
	}
}

// Apply the numbered SQL migrations to both tenant databases once before the
// suite. The runner records what it applied, so this is a no-op when `npm test`
// already migrated the throwaway databases.
execFileSync(process.execPath, ["scripts/migrate.mjs"], {
	env: process.env,
	stdio: "inherit",
});
