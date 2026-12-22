import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const root = fileURLToPath(new URL("..", import.meta.url));

// Reuse the developer's local Neon connection strings unless the caller already
// supplied them (for example CI). Values are never printed.
try {
	process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
} catch {
	// No .dev.vars; rely on the environment.
}

const ownerUrl = process.env.NEON_DATABASE_URL;
const connectorUrl = process.env.NEON_CONNECTOR_URL;
if (!ownerUrl) {
	console.error(
		"NEON_DATABASE_URL is required. Add it to step-06-neon-production/.dev.vars, or set it in the environment.",
	);
	process.exit(1);
}
if (!connectorUrl) {
	console.error(
		"NEON_CONNECTOR_URL is required. Add the connector role's dev-branch connection string to step-06-neon-production/.dev.vars.",
	);
	process.exit(1);
}

// Connect directly (not through a pooler) so CREATE DATABASE works.
const adminUrl = new URL(ownerUrl);
adminUrl.host = adminUrl.host.replace("-pooler", "");

const databaseName = `learn_mcp_test_${Date.now().toString(36)}_${Math.random()
	.toString(36)
	.slice(2, 8)}`;
const admin = new Client({ connectionString: adminUrl.toString() });
admin.on("error", () => {
	console.error("Neon admin connection error");
});

let failed = false;
try {
	await admin.connect();
	await admin.query(`CREATE DATABASE ${databaseName}`);
	console.log(`Created throwaway test database ${databaseName}.`);

	const ownerTestUrl = new URL(ownerUrl);
	ownerTestUrl.pathname = `/${databaseName}`;
	const connectorTestUrl = new URL(connectorUrl);
	connectorTestUrl.pathname = `/${databaseName}`;
	const env = {
		...process.env,
		NEON_DATABASE_URL: ownerTestUrl.toString(),
		NEON_CONNECTOR_URL: connectorTestUrl.toString(),
		CONNECTOR_DATABASE_URL: connectorTestUrl.toString(),
	};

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
	console.error("Test database setup failed:", error instanceof Error ? error.name : "Error");
} finally {
	try {
		await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
		console.log(`Dropped throwaway test database ${databaseName}.`);
	} catch (error) {
		console.error("Could not drop the test database:", error instanceof Error ? error.name : "Error");
	}
	await admin.end().catch(() => {});
}

process.exit(failed ? 1 : 0);
