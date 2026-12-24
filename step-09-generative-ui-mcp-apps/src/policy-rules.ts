/**
 * The rule splitter used by policy loading and the admin upload tool.
 * Pure TypeScript (no Worker imports) so scripts and tests can share it.
 */
export type PolicyRule = {
	/** 1-based line number in the source document, so a citation is checkable. */
	line: number;
	content: string;
};

const NUMBERED_RULE = /^\s*(\d+)\.\s+(.+?)\s*$/;

/**
 * Split a policy document into one passage per numbered rule.
 * A rule is a line like "1. text". Headings and blank lines are ignored but
 * still counted, so `line` is the real line number in the document.
 */
export function splitPolicyRules(text: string): PolicyRule[] {
	const rules: PolicyRule[] = [];
	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const match = NUMBERED_RULE.exec(lines[index] ?? "");
		if (!match) continue;
		const content = (match[2] ?? "").trim();
		if (!content) continue;
		rules.push({ line: index + 1, content });
	}
	return rules;
}
