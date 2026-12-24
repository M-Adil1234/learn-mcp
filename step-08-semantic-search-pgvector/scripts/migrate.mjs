import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const production = process.argv.includes("--production");
try {
	process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
} catch {
	// No .dev.vars; rely on the environment.
}

// Both tenant databases get the same numbered migrations:
//   shared     -> the shared Neon database (shared-tier companies, RLS)
//   enterprise -> the dedicated enterprise Neon database (own Hyperdrive)
const TARGETS = [
	{
		label: "shared",
		envName: production ? "NEON_PRODUCTION_DATABASE_URL" : "NEON_DATABASE_URL",
	},
	{
		label: "enterprise",
		envName: production
			? "NEON_PRODUCTION_ENTERPRISE_DATABASE_URL"
			: "NEON_ENTERPRISE_DATABASE_URL",
	},
];

const missing = TARGETS.filter((target) => !process.env[target.envName]);
if (missing.length > 0) {
	console.error(
		`Missing database URL${missing.length === 1 ? "" : "s"} for ${production ? "production" : "development"}: ${missing
			.map((target) => target.envName)
			.join(", ")}. Add them to step-08-semantic-search-pgvector/.dev.vars (see .dev.vars.example) or set them in the environment.`,
	);
	process.exit(1);
}

const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));
const files = (await readdir(directory))
	.filter((file) => file.endsWith(".sql"))
	.sort();

async function migrate(label, connectionString) {
	const client = new Client({ connectionString });
	client.on("error", () => {
		console.error(`Neon client error (${label})`);
	});
	await client.connect();
	try {
		await client.query(
			"SELECT pg_advisory_lock(hashtext('learn-mcp-step-08-migrations'))",
		);
		await client.query(
			`CREATE TABLE IF NOT EXISTS public.schema_migrations (
				name text PRIMARY KEY,
				applied_at timestamptz NOT NULL DEFAULT now()
			)`,
		);
		const applied = new Set(
			(await client.query("SELECT name FROM public.schema_migrations")).rows.map(
				(row) => row.name,
			),
		);
		let ran = 0;
		for (const file of files) {
			if (applied.has(file)) continue;
			const sql = await readFile(path.join(directory, file), "utf8");
			await client.query("BEGIN");
			try {
				await client.query(sql);
				await client.query(
					"INSERT INTO public.schema_migrations (name) VALUES ($1)",
					[file],
				);
				await client.query("COMMIT");
				console.log(`[${label}] Applied ${file}`);
				ran += 1;
			} catch (error) {
				await client.query("ROLLBACK").catch(() => {});
				throw new Error(
					`[${label}] Migration ${file} failed: ${error instanceof Error ? error.name : "Error"}`,
				);
			}
		}
		console.log(
			`[${label}] Migrations complete: ${ran} applied, ${files.length - ran} already applied.`,
		);
	} finally {
		await client
			.query("SELECT pg_advisory_unlock(hashtext('learn-mcp-step-08-migrations'))")
			.catch(() => {});
		await client.end().catch(() => {});
	}
}

for (const target of TARGETS) {
	await migrate(target.label, process.env[target.envName]);
}
