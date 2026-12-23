import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { runTenantTransaction } from "./db";
import type { TenantContext, TenantDatabaseBinding } from "./tenant";

type HyperdriveBindings = Partial<
	Record<TenantDatabaseBinding, { connectionString: string } | undefined>
>;

/**
 * The one place that turns a tenant context into a database connection.
 * Shared-tier companies use the shared Hyperdrive binding; enterprise
 * companies use their own Hyperdrive binding pointed at their own Neon
 * database. Tool code calls `forTenant(ctx, ...)` and never sees the tier.
 */
export function tenantConnectionString(
	ctx: Pick<TenantContext, "databaseBinding">,
	bindings: HyperdriveBindings = env as unknown as HyperdriveBindings,
): string {
	const binding = bindings[ctx.databaseBinding];
	if (!binding?.connectionString) {
		throw new Error("The company's database binding is not configured.");
	}
	return binding.connectionString;
}

/**
 * Run a function inside a transaction scoped to one verified company. The
 * tenant router chooses the database; `runTenantTransaction` sets the company
 * for that transaction only so row-level security applies in both tiers.
 */
export function forTenant<T>(
	ctx: TenantContext,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	return runTenantTransaction(
		{
			connectionString: tenantConnectionString(ctx),
			orgId: ctx.orgId,
		},
		fn,
	);
}
