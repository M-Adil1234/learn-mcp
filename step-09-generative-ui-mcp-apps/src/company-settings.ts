import type { Client } from "pg";
import { forTenant } from "./tenant-router";
import { tenantKey, type TenantContext } from "./tenant";
import {
	COMPANY_SETTINGS_SELECT,
	COMPANY_SETTINGS_UPSERT,
	CompanySettingsError,
	CURRENCY_PATTERN,
	SETTINGS_CACHE_TTL_SECONDS,
	SETTING_DEFAULTS,
	validateSettingsInput,
	type CompanySettings,
	type CompanySettingsInput,
} from "./company-settings-sql";

export {
	COMPANY_SETTINGS_QUERIES,
	COMPANY_SETTINGS_SELECT,
	COMPANY_SETTINGS_UPSERT,
	CompanySettingsError,
	CURRENCY_PATTERN,
	MAX_SALES_THRESHOLD,
	SETTINGS_CACHE_TTL_SECONDS,
	SETTING_DEFAULTS,
	validateSettingsInput,
} from "./company-settings-sql";
export type { CompanySettings, CompanySettingsInput } from "./company-settings-sql";

type SettingsRow = {
	currency: string;
	fiscal_year_start_month: number;
	sales_threshold: string;
	updated_at: Date | string;
	updated_by: string;
};

function toIso(value: Date | string): string {
	return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: SettingsRow): CompanySettings {
	return {
		currency: row.currency,
		fiscalYearStartMonth: row.fiscal_year_start_month,
		salesThreshold: Number(row.sales_threshold),
		updatedAt: toIso(row.updated_at),
		updatedBy: row.updated_by,
	};
}

export async function readCompanySettings(
	client: Pick<Client, "query">,
	orgId: string,
): Promise<CompanySettings> {
	const result = await client.query(COMPANY_SETTINGS_SELECT, [orgId]);
	const row = result.rows[0] as SettingsRow | undefined;
	if (!row) {
		return { ...SETTING_DEFAULTS, updatedAt: null, updatedBy: null };
	}
	return mapRow(row);
}

function parseCachedSettings(value: unknown, orgId: string): CompanySettings | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const candidate = value as Record<string, unknown>;
	// A cached entry must belong to this company, not merely sit under this key.
	if (candidate.orgId !== orgId) return null;
	if (typeof candidate.currency !== "string" || !CURRENCY_PATTERN.test(candidate.currency)) {
		return null;
	}
	if (
		typeof candidate.fiscalYearStartMonth !== "number" ||
		!Number.isInteger(candidate.fiscalYearStartMonth) ||
		candidate.fiscalYearStartMonth < 1 ||
		candidate.fiscalYearStartMonth > 12
	) {
		return null;
	}
	if (
		typeof candidate.salesThreshold !== "number" ||
		!Number.isFinite(candidate.salesThreshold) ||
		candidate.salesThreshold < 0
	) {
		return null;
	}
	if (candidate.updatedAt !== null && typeof candidate.updatedAt !== "string") {
		return null;
	}
	if (candidate.updatedBy !== null && typeof candidate.updatedBy !== "string") {
		return null;
	}
	return {
		currency: candidate.currency,
		fiscalYearStartMonth: candidate.fiscalYearStartMonth,
		salesThreshold: candidate.salesThreshold,
		updatedAt: candidate.updatedAt as string | null,
		updatedBy: candidate.updatedBy as string | null,
	};
}

function cacheValue(ctx: TenantContext, settings: CompanySettings): string {
	return JSON.stringify({ orgId: ctx.orgId, ...settings });
}

/**
 * Read settings for the caller's company. The KV cache is keyed with
 * `tenantKey(ctx, "settings")`, and the cached JSON also carries `orgId`,
 * which is verified on read so a misplaced or poisoned entry is never served.
 */
export async function getCompanySettings(
	env: Env,
	ctx: TenantContext,
): Promise<{ settings: CompanySettings; cached: boolean }> {
	const key = tenantKey(ctx, "settings");
	let stored: unknown = null;
	try {
		stored = await env.CACHE.get(key, "json");
	} catch {
		console.error("Company settings cache read failed");
	}
	if (stored !== null && stored !== undefined) {
		const parsed = parseCachedSettings(stored, ctx.orgId);
		if (parsed) return { settings: parsed, cached: true };
		await env.CACHE.delete(key).catch(() => {
			console.error("Company settings cache cleanup failed");
		});
	}

	const settings = await forTenant(ctx, (client) =>
		readCompanySettings(client, ctx.orgId),
	);
	try {
		await env.CACHE.put(key, cacheValue(ctx, settings), {
			expirationTtl: SETTINGS_CACHE_TTL_SECONDS,
		});
	} catch {
		console.error("Company settings cache write failed");
	}
	return { settings, cached: false };
}

async function clearSettingsCache(
	env: Env,
	ctx: TenantContext,
	saved: CompanySettings,
): Promise<void> {
	const key = tenantKey(ctx, "settings");
	for (let attempt = 0; attempt < 3; attempt += 1) {
		try {
			await env.CACHE.delete(key);
			return;
		} catch {
			// retry
		}
	}
	// If delete is unavailable, overwrite any stale entry with the saved value.
	try {
		await env.CACHE.put(key, cacheValue(ctx, saved), {
			expirationTtl: SETTINGS_CACHE_TTL_SECONDS,
		});
		return;
	} catch {
		// fall through
	}
	throw new CompanySettingsError(
		"The settings were saved, but the cached copy could not be cleared. Please try the update again.",
	);
}

/**
 * Update only the caller's company settings in Neon (through the tenant
 * router and forced RLS), then clear the cached copy.
 */
export async function updateCompanySettings(
	env: Env,
	ctx: TenantContext,
	input: CompanySettingsInput,
): Promise<CompanySettings> {
	validateSettingsInput(input);

	const saved = await forTenant(ctx, async (client) => {
		const current = await readCompanySettings(client, ctx.orgId);
		const next = {
			currency: input.currency ?? current.currency,
			fiscalYearStartMonth:
				input.fiscalYearStartMonth ?? current.fiscalYearStartMonth,
			salesThreshold: input.salesThreshold ?? current.salesThreshold,
		};
		const result = await client.query(COMPANY_SETTINGS_UPSERT, [
			ctx.orgId,
			next.currency,
			next.fiscalYearStartMonth,
			next.salesThreshold,
			ctx.userId,
		]);
		return mapRow(result.rows[0] as SettingsRow);
	});

	await clearSettingsCache(env, ctx, saved);
	return saved;
}
