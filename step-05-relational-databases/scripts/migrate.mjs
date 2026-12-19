import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

if (!process.env.NEON_DATABASE_URL) {
	try {
		process.loadEnvFile(new URL("../.dev.vars", import.meta.url));
	} catch {
		// No .dev.vars; rely on the environment.
	}
}

const connectionString = process.env.NEON_DATABASE_URL;
if (!connectionString) {
	console.error(
		"NEON_DATABASE_URL is required. Add it to step-05-relational-databases/.dev.vars or set it in the environment.",
	);
	process.exit(1);
}

const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));
const files = (await readdir(directory))
	.filter((file) => file.endsWith(".sql"))
	.sort();

const client = new Client({ connectionString });
client.on("error", (error) => {
	console.error("Neon client error:", error.message);
});

await client.connect();
try {
	await client.query(
		"SELECT pg_advisory_lock(hashtext('learn-mcp-step-05-migrations'))",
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
			console.log(`Applied ${file}`);
			ran += 1;
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {});
			throw new Error(`Migration ${file} failed: ${error.message}`);
		}
	}
	console.log(
		`Migrations complete: ${ran} applied, ${files.length - ran} already applied.`,
	);
} finally {
	await client
		.query("SELECT pg_advisory_unlock(hashtext('learn-mcp-step-05-migrations'))")
		.catch(() => {});
	await client.end().catch(() => {});
}
