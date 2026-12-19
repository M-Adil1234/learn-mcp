import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const root = fileURLToPath(new URL("..", import.meta.url));

// Reuse the developer's local Neon connection string unless the caller already
// supplied one (for example CI). The value is never printed.
try {
	process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
} catch {
	// No .dev.vars; rely on the environment.
}

const baseUrl = process.env.NEON_DATABASE_URL;
if (!baseUrl) {
	console.error(
		"NEON_DATABASE_URL is required. Add it to step-05-relational-databases/.dev.vars, or set it in the environment.",
	);
	process.exit(1);
}

// Connect directly (not through a pooler) so CREATE DATABASE works.
const adminUrl = new URL(baseUrl);
adminUrl.host = adminUrl.host.replace("-pooler", "");

const databaseName = `learn_mcp_test_${Date.now().toString(36)}_${Math.random()
	.toString(36)
	.slice(2, 8)}`;
const admin = new Client({ connectionString: adminUrl.toString() });
admin.on("error", (error) => {
	console.error("Neon admin connection error:", error.message);
});

let failed = false;
try {
	await admin.connect();
	await admin.query(`CREATE DATABASE ${databaseName}`);
	console.log(`Created throwaway test database ${databaseName}.`);

	const testUrl = new URL(baseUrl);
	testUrl.pathname = `/${databaseName}`;
	const env = { ...process.env, NEON_DATABASE_URL: testUrl.toString() };

	const run = (args) => {
		const result = spawnSync(process.execPath, args, {
			cwd: root,
			env,
			stdio: "inherit",
		});
		if (result.status !== 0) failed = true;
	};

	run(["scripts/migrate.mjs"]);
	run(["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.config.ts"]);
	run([
		"node_modules/vitest/vitest.mjs",
		"run",
		"--config",
		"vitest.db.config.ts",
	]);
} catch (error) {
	failed = true;
	console.error("Test database setup failed:", error.message);
} finally {
	try {
		await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
		console.log(`Dropped throwaway test database ${databaseName}.`);
	} catch (error) {
		console.error("Could not drop the test database:", error.message);
	}
	await admin.end().catch(() => {});
}

process.exit(failed ? 1 : 0);
