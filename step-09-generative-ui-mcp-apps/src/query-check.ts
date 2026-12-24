/**
 * Static check for the query-level guarantee that row-level security cannot
 * give: every business query must carry the company column in its own SQL.
 *
 * - INSERT must name org_id in its column list.
 * - SELECT, UPDATE and DELETE must have a WHERE clause that compares org_id.
 *
 * The data matrix proves that RLS hides other companies' rows even when this
 * check is broken. This check catches the bug RLS cannot see: a missing
 * org_id filter in tool code (book lesson 19.12).
 */
export function queryHasTenantFilter(sql: string): boolean {
	const normalized = sql.replace(/\s+/g, " ").trim();
	if (/^INSERT\s+INTO\b/i.test(normalized)) {
		return /^INSERT\s+INTO\s+[\w."]+\s*\([^)]*\borg_id\b[^)]*\)/i.test(normalized);
	}
	if (/^(SELECT|UPDATE|DELETE)\b/i.test(normalized)) {
		const whereIndex = normalized.search(/\bWHERE\b/i);
		if (whereIndex === -1) return false;
		const whereClause = normalized.slice(whereIndex);
		return /\borg_id\s*=/i.test(whereClause);
	}
	return /\borg_id\b/i.test(normalized);
}

export function missingTenantFilter(
	queries: Array<{ name: string; sql: string }>,
): string[] {
	return queries
		.filter((query) => !queryHasTenantFilter(query.sql))
		.map((query) => query.name);
}
