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

const TARGETS = [
	{
		label: "shared",
		ownerEnv: "NEON_DATABASE_URL",
		connectorEnv: "NEON_CONNECTOR_URL",
		prefix: "learn_mcp_test",
	},
	{
		label: "enterprise",
		ownerEnv: "NEON_ENTERPRISE_DATABASE_URL",
		connectorEnv: "NEON_ENTERPRISE_CONNECTOR_URL",
		prefix: "learn_mcp_test_ent",
	},
];

for (const target of TARGETS) {
	if (!process.env[target.ownerEnv]) {
		console.error(
			`${target.ownerEnv} is required for the ${target.label} test database. Add it to step-08-semantic-search-pgvector/.dev.vars, or set it in the environment.`,
		);
		process.exit(1);
	}
	if (!process.env[target.connectorEnv]) {
		console.error(
			`${target.connectorEnv} is required for the ${target.label} test database. Add the connector role's connection string to step-08-semantic-search-pgvector/.dev.vars.`,
		);
		process.exit(1);
	}
}

function adminUrlFor(ownerUrl) {
	// Connect directly (not through a pooler) so CREATE DATABASE works.
	const adminUrl = new URL(ownerUrl);
	adminUrl.host = adminUrl.host.replace("-pooler", "");
	return adminUrl;
}

const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const created = [];

async function main() {
	for (const target of TARGETS) {
		const ownerUrl = process.env[target.ownerEnv];
		const connectorUrl = process.env[target.connectorEnv];
		const adminUrl = adminUrlFor(ownerUrl);
		const databaseName = `${target.prefix}_${suffix}`;
		const admin = new Client({ connectionString: adminUrl.toString() });
		admin.on("error", () => {
			console.error(`Neon admin connection error (${target.label})`);
		});
		await admin.connect();
		try {
			await admin.query(`CREATE DATABASE ${databaseName}`);
			console.log(`Created throwaway ${target.label} test database ${databaseName}.`);
			created.push({ target, admin, databaseName });
		} catch (error) {
			await admin.end().catch(() => {});
			throw error;
		}

		// Test-scoped URLs for the Worker (owner for setup, connector via Hyperdrive).
		const ownerTestUrl = new URL(ownerUrl);
		ownerTestUrl.pathname = `/${databaseName}`;
		const connectorTestUrl = new URL(connectorUrl);
		connectorTestUrl.pathname = `/${databaseName}`;
		target.env = {
			owner: ownerTestUrl.toString(),
			connector: connectorTestUrl.toString(),
		};
	}

	const shared = TARGETS[0].env;
	const enterprise = TARGETS[1].env;
	const env = {
		...process.env,
		NEON_DATABASE_URL: shared.owner,
		NEON_CONNECTOR_URL: shared.connector,
		CONNECTOR_DATABASE_URL: shared.connector,
		NEON_ENTERPRISE_DATABASE_URL: enterprise.owner,
		NEON_ENTERPRISE_CONNECTOR_URL: enterprise.connector,
		CONNECTOR_ENTERPRISE_DATABASE_URL: enterprise.connector,
	};

	let failed = false;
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
	run(["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.db.config.ts"]);
	return failed;
}

let failed = false;
try {
	failed = await main();
} catch (error) {
	failed = true;
	console.error(
		"Test database setup failed:",
		error instanceof Error ? error.name : "Error",
	);
} finally {
	for (const { target, admin, databaseName } of created) {
		try {
			await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
			console.log(`Dropped throwaway ${target.label} test database ${databaseName}.`);
		} catch (error) {
			console.error(
				`Could not drop the ${target.label} test database:`,
				error instanceof Error ? error.name : "Error",
			);
		}
		await admin.end().catch(() => {});
	}
}

process.exit(failed ? 1 : 0);
