import {
	SkillsExtension,
	skillEntry,
	type Skill,
	type SkillReadResult,
	type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "./tenant";
import { loadCompanyPlaybook, renderCompanyPlaybookSkill } from "./company-playbook";
import monthlySalesReviewSkillMd from "./skills/monthly-sales-review/v1/SKILL.md?raw";
import monthlySalesReviewChecklist from "./skills/monthly-sales-review/v1/references/report-checklist.md?raw";

const SHARED_SKILL_URI = "skill://monthly-sales-review/SKILL.md";
const SHARED_CHECKLIST_URI =
	"skill://monthly-sales-review/references/report-checklist.md";
const PLAYBOOK_SKILL_URI = "skill://company-playbook/SKILL.md";

/**
 * The shared skill's files live in `src/skills/monthly-sales-review/v1/`.
 * They contain only procedure: no company data or company-specific terms.
 */
export const SHARED_SKILL_FILES: Record<string, string> = {
	"SKILL.md": monthlySalesReviewSkillMd,
	"references/report-checklist.md": monthlySalesReviewChecklist,
};

const sharedSkillFilesByUri: Record<string, string> = {
	[SHARED_SKILL_URI]: monthlySalesReviewSkillMd,
	[SHARED_CHECKLIST_URI]: monthlySalesReviewChecklist,
};

let sharedSkillPromise: Promise<Skill> | undefined;

function sharedSkill(): Promise<Skill> {
	// The shared entry is identical for every caller and contains no company
	// data, so its digest can be built once per isolate.
	sharedSkillPromise ??= skillEntry("monthly-sales-review", SHARED_SKILL_FILES);
	return sharedSkillPromise;
}

async function playbookSkill(tenant: TenantContext): Promise<{
	skill: Skill;
	markdown: string;
}> {
	const loaded = await loadCompanyPlaybook(tenant);
	const markdown = renderCompanyPlaybookSkill(loaded);
	const skill = await skillEntry("company-playbook", { "SKILL.md": markdown });
	return { skill, markdown };
}

/**
 * Per-request skill source. It reads the company from the tenant context
 * resolved from the verified token (never from tool or skill input). The
 * shared skill is listed for every caller; the company playbook is rebuilt
 * from that company's Neon row on every list/get/read, so its digests change
 * as soon as an admin updates the playbook.
 */
export function createSkillSource(options: {
	tenant: () => TenantContext;
}): SkillSource {
	return {
		async list(params) {
			if (params.cursor) return { skills: [] };
			const tenant = options.tenant();
			const [shared, playbook] = await Promise.all([
				sharedSkill(),
				playbookSkill(tenant),
			]);
			return { skills: [shared, playbook.skill] };
		},
		async get(uri) {
			if (uri === SHARED_SKILL_URI) return sharedSkill();
			if (uri === PLAYBOOK_SKILL_URI) {
				const tenant = options.tenant();
				const playbook = await playbookSkill(tenant);
				return playbook.skill;
			}
			return undefined;
		},
		async read(uri): Promise<SkillReadResult | undefined> {
			const shared = sharedSkillFilesByUri[uri];
			if (shared !== undefined) {
				return { text: shared, mimeType: "text/markdown" };
			}
			if (uri === PLAYBOOK_SKILL_URI) {
				const tenant = options.tenant();
				const playbook = await playbookSkill(tenant);
				return { text: playbook.markdown, mimeType: "text/markdown" };
			}
			return undefined;
		},
	};
}

/**
 * Build the Skills over MCP extension for one request. `cacheHint` keeps
 * caller-specific skills/list, skills/get and file reads uncached and marked
 * private, so no shared cache can hand one company's playbook to another.
 */
export function createSkillsExtension(options: {
	tenant: () => TenantContext;
}): SkillsExtension {
	return new SkillsExtension({
		source: createSkillSource(options),
		cacheHint: { ttlMs: 0, cacheScope: "private" },
	});
}
