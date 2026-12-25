/**
 * Pure playbook definitions, validation and SQL, kept free of Worker-only
 * imports so the static query check and database tests can import them.
 */
export type CompanyPlaybookValues = {
	salesTarget: number;
	productTerms: string;
	signoffSteps: string;
};

export type CompanyPlaybookRecord = {
	salesTarget: number | null;
	productTerms: string | null;
	signoffSteps: string | null;
	updatedAt: string | null;
	updatedBy: string | null;
};

export type CompanyPlaybookInput = {
	salesTarget: number;
	productTerms: string;
	signoffSteps: string;
};

export class CompanyPlaybookError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CompanyPlaybookError";
	}
}

export const MAX_PLAYBOOK_SALES_TARGET = 9999999999.99;
export const MAX_PLAYBOOK_TERMS_LENGTH = 500;
export const MAX_PLAYBOOK_SIGNOFF_LENGTH = 500;
export const MAX_PLAYBOOK_UPDATED_BY_LENGTH = 200;

export const COMPANY_PLAYBOOK_SELECT = `SELECT
		sales_target::text AS sales_target,
		product_terms,
		signoff_steps,
		updated_at,
		updated_by
	FROM public.company_playbook
	WHERE org_id = $1`;

export const COMPANY_PLAYBOOK_UPSERT = `INSERT INTO public.company_playbook
		(org_id, sales_target, product_terms, signoff_steps, updated_at, updated_by)
	VALUES ($1, $2, $3, $4, now(), $5)
	ON CONFLICT (org_id) DO UPDATE SET
		sales_target = EXCLUDED.sales_target,
		product_terms = EXCLUDED.product_terms,
		signoff_steps = EXCLUDED.signoff_steps,
		updated_at = now(),
		updated_by = EXCLUDED.updated_by
	RETURNING
		sales_target::text AS sales_target,
		product_terms,
		signoff_steps,
		updated_at,
		updated_by`;

/** Every playbook query, exported for the static tenant-filter check. */
export const COMPANY_PLAYBOOK_QUERIES: Array<{ name: string; sql: string }> = [
	{ name: "company_playbook.select", sql: COMPANY_PLAYBOOK_SELECT },
	{ name: "company_playbook.upsert", sql: COMPANY_PLAYBOOK_UPSERT },
];

function plainTrimmedText(value: unknown, field: string, max: number): string {
	if (typeof value !== "string") {
		throw new CompanyPlaybookError(`${field} must be plain text.`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new CompanyPlaybookError(`${field} must not be empty.`);
	}
	if (trimmed.length > max) {
		throw new CompanyPlaybookError(`${field} must be at most ${max} characters.`);
	}
	if (trimmed.includes("\0")) {
		throw new CompanyPlaybookError(`${field} must not contain null characters.`);
	}
	return trimmed;
}

/**
 * Validate the admin's playbook input and return the plain values to store.
 * Length limits match the database checks and the tool's input schema.
 */
export function validatePlaybookInput(
	input: CompanyPlaybookInput,
): CompanyPlaybookValues {
	const salesTarget = input.salesTarget;
	if (
		typeof salesTarget !== "number" ||
		!Number.isFinite(salesTarget) ||
		salesTarget < 0 ||
		salesTarget > MAX_PLAYBOOK_SALES_TARGET ||
		Math.round(salesTarget * 100) !== salesTarget * 100
	) {
		throw new CompanyPlaybookError(
			`salesTarget must be a non-negative amount up to ${MAX_PLAYBOOK_SALES_TARGET} with at most two decimal places.`,
		);
	}
	return {
		salesTarget,
		productTerms: plainTrimmedText(
			input.productTerms,
			"productTerms",
			MAX_PLAYBOOK_TERMS_LENGTH,
		),
		signoffSteps: plainTrimmedText(
			input.signoffSteps,
			"signoffSteps",
			MAX_PLAYBOOK_SIGNOFF_LENGTH,
		),
	};
}
