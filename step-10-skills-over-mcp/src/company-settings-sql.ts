/**
 * Pure settings definitions and SQL, kept free of Worker-only imports so the
 * static query check and database tests can import them directly.
 */
export type CompanySettings = {
	currency: string;
	fiscalYearStartMonth: number;
	salesThreshold: number;
	updatedAt: string | null;
	updatedBy: string | null;
};

export type CompanySettingsInput = {
	currency?: string;
	fiscalYearStartMonth?: number;
	salesThreshold?: number;
};

export class CompanySettingsError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CompanySettingsError";
	}
}

export const SETTINGS_CACHE_TTL_SECONDS = 300;
export const SETTING_DEFAULTS = {
	currency: "USD",
	fiscalYearStartMonth: 1,
	salesThreshold: 0,
} as const;

export const CURRENCY_PATTERN = /^[A-Z]{3}$/;
export const MAX_SALES_THRESHOLD = 9999999999.99;

export const COMPANY_SETTINGS_SELECT = `SELECT currency, fiscal_year_start_month,
		sales_threshold::text AS sales_threshold, updated_at, updated_by
	FROM public.company_settings
	WHERE org_id = $1`;

export const COMPANY_SETTINGS_UPSERT = `INSERT INTO public.company_settings
		(org_id, currency, fiscal_year_start_month, sales_threshold, updated_at, updated_by)
	VALUES ($1, $2, $3, $4, now(), $5)
	ON CONFLICT (org_id) DO UPDATE SET
		currency = EXCLUDED.currency,
		fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
		sales_threshold = EXCLUDED.sales_threshold,
		updated_at = now(),
		updated_by = EXCLUDED.updated_by
	RETURNING currency, fiscal_year_start_month,
		sales_threshold::text AS sales_threshold, updated_at, updated_by`;

/** Every settings query, exported for the static tenant-filter check. */
export const COMPANY_SETTINGS_QUERIES: Array<{ name: string; sql: string }> = [
	{ name: "company_settings.select", sql: COMPANY_SETTINGS_SELECT },
	{ name: "company_settings.upsert", sql: COMPANY_SETTINGS_UPSERT },
];

export function validateSettingsInput(input: CompanySettingsInput): void {
	const provided = [
		input.currency !== undefined,
		input.fiscalYearStartMonth !== undefined,
		input.salesThreshold !== undefined,
	].filter(Boolean).length;
	if (provided === 0) {
		throw new CompanySettingsError(
			"Provide at least one setting to update: currency, fiscalYearStartMonth or salesThreshold.",
		);
	}
	if (input.currency !== undefined && !CURRENCY_PATTERN.test(input.currency)) {
		throw new CompanySettingsError(
			"currency must be a three-letter uppercase ISO currency code, for example USD.",
		);
	}
	if (
		input.fiscalYearStartMonth !== undefined &&
		(!Number.isInteger(input.fiscalYearStartMonth) ||
			input.fiscalYearStartMonth < 1 ||
			input.fiscalYearStartMonth > 12)
	) {
		throw new CompanySettingsError(
			"fiscalYearStartMonth must be a whole number from 1 to 12.",
		);
	}
	if (input.salesThreshold !== undefined) {
		const value = input.salesThreshold;
		if (
			typeof value !== "number" ||
			!Number.isFinite(value) ||
			value < 0 ||
			value > MAX_SALES_THRESHOLD ||
			Math.round(value * 100) !== value * 100
		) {
			throw new CompanySettingsError(
				"salesThreshold must be a non-negative amount up to 9999999999.99 with at most two decimal places.",
			);
		}
	}
}
