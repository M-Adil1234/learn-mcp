import { Client } from "pg";

/** The Worker binding for the Neon Postgres connection string (a Worker secret). */
export type NeonEnv = {
	NEON_DATABASE_URL: string;
};

/**
 * Open a short-lived node-postgres connection for one tool call, run `fn`,
 * and always close it. An error listener is attached before connecting, as
 * required for Workers: a dropped connection is logged instead of becoming
 * an unhandled error event that crashes the request.
 */
export async function withNeonClient<T>(
	env: NeonEnv,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	if (!env.NEON_DATABASE_URL) {
		throw new Error(
			"NEON_DATABASE_URL is not set. Add it to .dev.vars for local development and as a Worker secret for deployment.",
		);
	}
	const client = new Client({ connectionString: env.NEON_DATABASE_URL });
	client.on("error", (error: Error) => {
		console.error("Neon client error:", error.message);
	});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		await client.end().catch((error: Error) => {
			console.error("Neon client close error:", error.message);
		});
	}
}
