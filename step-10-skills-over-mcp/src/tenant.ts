/**
 * Tenant module: resolves one tenant context per request from the verified
 * access token and D1, and owns every tenant-scoped naming helper.
 *
 * `orgId` comes only from the verified token: the user picks a company when
 * they connect, and a token speaks for that one company for its whole life.
 * Membership and the current role are re-checked against D1 on every request,
 * so removing a member or demoting an admin applies on their next call.
 */
export type TenantTier = "shared" | "enterprise";
export type TenantDatabaseBinding = "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";

export type TenantContext = {
	orgId: string;
	userId: string;
	/** Current membership role read from D1 for this request. */
	role: string;
	tier: TenantTier;
	/** Hyperdrive binding name from the tenants registry; only the router reads it. */
	databaseBinding: TenantDatabaseBinding;
};

/** Carried with later queue messages, Workflow runs, tasks and events. */
export type TenantEnvelope = {
	orgId: string;
	userId: string;
	requestId: string;
};

export const NO_COMPANY_MESSAGE =
	"This access token does not name a company. Reconnect the app and sign in again.";
export const NOT_MEMBER_MESSAGE =
	"You are not a member of this company. Reconnect the app and sign in again.";
export const NOT_CONFIGURED_MESSAGE =
	"This company is not configured for data access yet. Contact the server operator.";
export const NO_TENANT_CONTEXT_MESSAGE =
	"No company context is active for this request.";

export type TenantResolution =
	| { ok: true; tenant: TenantContext }
	| { ok: false; status: 403; message: string };

const TIER_BINDINGS: Record<TenantTier, TenantDatabaseBinding> = {
	shared: "HYPERDRIVE",
	enterprise: "HYPERDRIVE_ENTERPRISE",
};

function nonEmpty(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolve the tenant context from verified token claims. Never takes a
 * company or user id from tool input.
 */
export async function resolveTenant(
	db: D1Database,
	claims: { userId?: unknown; orgId?: unknown },
): Promise<TenantResolution> {
	const userId = nonEmpty(claims.userId);
	const orgId = nonEmpty(claims.orgId);
	if (!userId || !orgId) {
		return { ok: false, status: 403, message: NO_COMPANY_MESSAGE };
	}

	const row = await db
		.prepare(
			`SELECT m.role AS role, t.tier AS tier, t.database_binding AS databaseBinding
			 FROM member m
			 LEFT JOIN tenants t ON t.org_id = m.organizationId
			 WHERE m.userId = ? AND m.organizationId = ?
			 LIMIT 1`,
		)
		.bind(userId, orgId)
		.first<{
			role: string | null;
			tier: string | null;
			databaseBinding: string | null;
		}>();

	if (!row) {
		return { ok: false, status: 403, message: NOT_MEMBER_MESSAGE };
	}
	const role = nonEmpty(row.role);
	if (!role) {
		return { ok: false, status: 403, message: NOT_MEMBER_MESSAGE };
	}

	const tier = row.tier;
	const databaseBinding = row.databaseBinding;
	if (
		(tier !== "shared" && tier !== "enterprise") ||
		databaseBinding !== TIER_BINDINGS[tier]
	) {
		return { ok: false, status: 403, message: NOT_CONFIGURED_MESSAGE };
	}

	return {
		ok: true,
		tenant: { orgId, userId, role, tier, databaseBinding },
	};
}

/** True when the current role includes the organization plugin's admin role. */
export function isAdmin(tenant: Pick<TenantContext, "role">): boolean {
	return tenant.role
		.split(",")
		.map((role) => role.trim())
		.includes("admin");
}

/**
 * Build a KV or cache key that can never be shared by two companies.
 * Example: tenantKey(ctx, "settings") -> `org:<orgId>:settings`.
 * Each part is URI-encoded so a colon inside one part cannot forge another part.
 */
export function tenantKey(
	ctx: Pick<TenantContext, "orgId">,
	...parts: Array<string | number>
): string {
	const orgId = nonEmpty(ctx?.orgId);
	if (!orgId) throw new Error("A tenant org id is required for a tenant key.");
	if (parts.length === 0) {
		throw new Error("A tenant key needs at least one part after the company.");
	}
	const segments = parts.map((part) => {
		const raw = String(part);
		if (!raw) throw new Error("Tenant key parts must not be empty.");
		return encodeURIComponent(raw);
	});
	return `org:${encodeURIComponent(orgId)}:${segments.join(":")}`;
}

/** Deterministic Durable Object name for one company, e.g. `org:<orgId>`. */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId">): string {
	const orgId = nonEmpty(ctx?.orgId);
	if (!orgId) {
		throw new Error("A tenant org id is required for a tenant object name.");
	}
	return `org:${encodeURIComponent(orgId)}`;
}

/** Build the envelope carried by later queues, Workflows, tasks and events. */
export function tenantEnvelope(
	ctx: Pick<TenantContext, "orgId" | "userId">,
	requestId: string,
): TenantEnvelope {
	const orgId = nonEmpty(ctx?.orgId);
	const userId = nonEmpty(ctx?.userId);
	const id = nonEmpty(requestId);
	if (!orgId || !userId || !id) {
		throw new Error("A tenant envelope needs orgId, userId and requestId.");
	}
	return { orgId, userId, requestId: id };
}
