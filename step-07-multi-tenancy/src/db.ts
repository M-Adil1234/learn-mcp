import { Client } from "pg";

/** One company's database connection, already chosen by the tenant router. */
export type TenantDatabase = {
	connectionString: string;
	orgId: string;
};

/**
 * Run `fn` inside one Postgres transaction as a single company.
 *
 * The company is set with set_config('app.tenant_id', $1, true): the last
 * argument makes it transaction-local, so a pooled connection never carries
 * one company's setting into the next request. The value is passed as a
 * parameter, never interpolated into SQL.
 *
 * Every business query goes through the tenant router, which chooses the
 * shared or dedicated database and then calls this helper. If no company is
 * set, the row-level security policies compare against null and fail closed.
 */
export async function runTenantTransaction<T>(
	ctx: TenantDatabase,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	if (!ctx.connectionString) {
		throw new Error("Database connection is not configured.");
	}
	if (!ctx.orgId) {
		throw new Error("No company is set for this request.");
	}

	const client = new Client({ connectionString: ctx.connectionString });
	let closing = false;
	client.on("error", () => {
		// Never log rows, connection strings or query values. A socket error
		// raised after we intentionally close the client is not a failure.
		if (!closing) console.error("Database client error");
	});

	await client.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [
			ctx.orgId,
		]);
		const result = await fn(client);
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	} finally {
		closing = true;
		await client.end().catch(() => {
			console.error("Database client close error");
		});
	}
}

/** Safe, row-free logging for unexpected database errors. */
export function logDatabaseError(scope: string, error: unknown): void {
	const candidate = error as { name?: unknown; code?: unknown } | null;
	const name =
		candidate && typeof candidate.name === "string"
			? candidate.name
			: "Error";
	const code =
		candidate && typeof candidate.code === "string"
			? candidate.code
			: undefined;
	console.error(scope, code ? `${name} (${code})` : name);
}
