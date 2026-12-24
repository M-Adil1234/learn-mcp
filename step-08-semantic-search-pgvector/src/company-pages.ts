import { env } from "cloudflare:workers";
import { auth } from "./auth";
import { escapeHtml, htmlResponse, messagePage, pageShell } from "./pages";

const APP_LABEL = "learn-mcp-step-08";

type SessionData = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;

function sameOriginOrAllowed(request: Request, url: URL): boolean {
	const origin = request.headers.get("origin");
	if (!origin) return true;
	// Privacy modes can turn a same-origin form POST's Origin into the opaque
	// value "null" (e.g. Chrome under Referrer-Policy: no-referrer). The
	// browser-controlled Sec-Fetch-Site header still proves same-origin then;
	// a cross-site POST sends Sec-Fetch-Site: cross-site or omits it.
	if (origin === "null") {
		return request.headers.get("sec-fetch-site") === "same-origin";
	}
	try {
		return new URL(origin).origin === url.origin;
	} catch {
		return false;
	}
}

function errorPage(
	request: Request,
	status: number,
	title: string,
	heading: string,
	message: string,
): Response {
	return htmlResponse(messagePage({ title, heading, message }), status, request);
}

function redirectTo(location: string): Response {
	return new Response(null, {
		status: 303,
		headers: {
			location,
			"cache-control": "no-store",
			"referrer-policy": "no-referrer",
		},
	});
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
	try {
		const body = await request.text();
		if (body.length > 10_000) return null;
		return new URLSearchParams(body);
	} catch {
		return null;
	}
}

function isExpired(value: unknown): boolean {
	const time =
		value instanceof Date
			? value.getTime()
			: typeof value === "number"
				? value
				: Date.parse(String(value ?? ""));
	return !Number.isFinite(time) || time <= Date.now();
}

type CompanyRow = {
	orgId: string;
	name: string;
	role: string;
	tier: string;
};

type InvitationRow = {
	id: string;
	organizationId: string;
	email: string;
	role: string | null;
	status: string;
	expiresAt: unknown;
	organizationName: string;
};

async function sessionFor(request: Request): Promise<SessionData | null> {
	try {
		return await auth.api.getSession({ headers: request.headers });
	} catch {
		return null;
	}
}

async function listCompaniesForUser(userId: string): Promise<CompanyRow[]> {
	const result = await env.AUTH_DB.prepare(
		`SELECT o.id AS orgId, o.name AS name, m.role AS role, t.tier AS tier
		 FROM member m
		 JOIN organization o ON o.id = m.organizationId
		 JOIN tenants t ON t.org_id = o.id
		 WHERE m.userId = ?
		 ORDER BY o.createdAt, o.id`,
	)
		.bind(userId)
		.all<CompanyRow>();
	return result.results ?? [];
}

async function activeOrganizationIdFor(session: SessionData): Promise<string | null> {
	const row = await env.AUTH_DB.prepare(
		"SELECT activeOrganizationId AS organizationId FROM session WHERE token = ? LIMIT 1",
	)
		.bind(session.session.token)
		.first<{ organizationId: string | null }>();
	return row?.organizationId ?? null;
}

function companiesPageHtml(options: {
	email: string;
	companies: CompanyRow[];
	activeOrgId: string | null;
	switched: boolean;
}): string {
	const activeCompany = options.companies.find(
		(company) => company.orgId === options.activeOrgId,
	);
	const notice =
		options.switched && activeCompany
			? `<p class="ok" role="status">Active company is now <strong>${escapeHtml(activeCompany.name)}</strong>. Reconnect your AI app and sign in again so its next token speaks for this company.</p>`
			: "";
	const items = options.companies
		.map((company) => {
			const isActive = company.orgId === options.activeOrgId;
			return `<li class="company">
	<p><strong>${escapeHtml(company.name)}</strong> <code>${escapeHtml(company.orgId)}</code></p>
	<p class="note">Role: ${escapeHtml(company.role)} &middot; Tier: ${escapeHtml(company.tier)}${isActive ? " &middot; <strong>Active in this browser session</strong>" : ""}</p>
	<form method="post" action="/companies/switch">
		<input type="hidden" name="organizationId" value="${escapeHtml(company.orgId)}">
		<button type="submit" class="primary"${isActive ? " disabled" : ""}>${isActive ? "Active company" : "Use this company"}</button>
	</form>
</li>`;
		})
		.join("\n");
	return `<main class="card" id="card">
  <p class="eyebrow">${APP_LABEL}</p>
  <h1>Choose a company</h1>
  <p>Signed in as <strong>${escapeHtml(options.email)}</strong>. You belong to ${options.companies.length} ${options.companies.length === 1 ? "company" : "companies"}.</p>
  <p id="switched" class="ok" role="status"${options.switched ? "" : " hidden"}>${notice}</p>
  <ul class="companies">
${items || "<li>You do not belong to any company yet.</li>"}
  </ul>
  <p class="note">Switching changes the active company for this browser session only. Your AI app keeps using the company from its current token until you reconnect it and sign in again. No MCP tool can switch companies.</p>
  <p class="note"><a href="/">Back to the server page</a></p>
</main>`;
}

/** GET /companies: signed-in company picker for the browser. */
export async function companiesPageResponse(request: Request): Promise<Response> {
	const session = await sessionFor(request);
	if (!session) {
		return htmlResponse(
			pageShell({
				title: `Choose a company - ${APP_LABEL}`,
				body: `<main class="card" id="card">
  <p class="eyebrow">${APP_LABEL}</p>
  <h1>Choose a company</h1>
  <p>Sign in to see the companies you belong to and choose which one this browser session works in.</p>
  <p><a href="/sign-in?next=%2Fcompanies">Sign in</a></p>
  <p class="note">No MCP tool can switch companies. You reconnect your AI app after choosing.</p>
</main>`,
			}),
			200,
			request,
		);
	}

	const companies = await listCompaniesForUser(session.user.id);
	const activeOrgId = await activeOrganizationIdFor(session);
	const url = new URL(request.url);
	const switched = url.searchParams.get("switched") === "1";
	return htmlResponse(
		pageShell({
			title: `Choose a company - ${APP_LABEL}`,
			body: companiesPageHtml({
				email: session.user.email,
				companies,
				activeOrgId,
				switched,
			}),
		}),
		200,
		request,
	);
}

/** POST /companies/switch: change the active company for the signed-in session. */
export async function switchCompanyResponse(
	request: Request,
	url: URL,
): Promise<Response> {
	if (!sameOriginOrAllowed(request, url)) {
		return errorPage(
			request,
			403,
			"Request refused",
			"Forbidden",
			"This company switch came from another site and was refused.",
		);
	}
	const session = await sessionFor(request);
	if (!session) {
		return redirectTo("/sign-in?next=%2Fcompanies");
	}
	const form = await readForm(request);
	const organizationId = form?.get("organizationId")?.trim() ?? "";
	if (!organizationId || organizationId.length > 200) {
		return errorPage(
			request,
			400,
			"Choose a company",
			"Choose a company",
			"Pick one of your companies and try again.",
		);
	}

	const membership = await env.AUTH_DB.prepare(
		`SELECT m.id AS id, o.name AS name
		 FROM member m
		 JOIN organization o ON o.id = m.organizationId
		 JOIN tenants t ON t.org_id = o.id
		 WHERE m.userId = ? AND m.organizationId = ?
		 LIMIT 1`,
	)
		.bind(session.user.id, organizationId)
		.first<{ id: string; name: string }>();
	if (!membership) {
		return errorPage(
			request,
			403,
			"Not a member",
			"Forbidden: you are not a member of that company",
			"You can only choose a company you belong to. Your active company was not changed.",
		);
	}

	try {
		await auth.api.setActiveOrganization({
			headers: request.headers,
			body: { organizationId },
		});
	} catch {
		return errorPage(
			request,
			403,
			"Could not switch",
			"Could not switch to that company",
			"The company was not changed. Return to the company list and try again.",
		);
	}
	return redirectTo("/companies?switched=1");
}

async function loadInvitation(id: string): Promise<InvitationRow | null> {
	if (!id || id.length > 200) return null;
	return env.AUTH_DB.prepare(
		`SELECT i.id AS id, i.organizationId AS organizationId, i.email AS email,
		        i.role AS role, i.status AS status, i.expiresAt AS expiresAt,
		        o.name AS organizationName
		 FROM invitation i
		 JOIN organization o ON o.id = i.organizationId
		 WHERE i.id = ?
		 LIMIT 1`,
	)
		.bind(id)
		.first<InvitationRow>();
}

function checkInvitationForSession(
	invitation: InvitationRow | null,
	session: SessionData,
): { ok: true; invitation: InvitationRow } | { ok: false; status: number; message: string } {
	if (!invitation) {
		return {
			ok: false,
			status: 404,
			message: "This invitation does not exist or was withdrawn.",
		};
	}
	if (invitation.status !== "pending") {
		return {
			ok: false,
			status: 400,
			message: "This invitation has already been used or is no longer pending.",
		};
	}
	if (isExpired(invitation.expiresAt)) {
		return {
			ok: false,
			status: 400,
			message: "This invitation has expired. Ask a company admin to send a new one.",
		};
	}
	if (
		String(invitation.email).toLowerCase() !==
		String(session.user.email).toLowerCase()
	) {
		return {
			ok: false,
			status: 403,
			message:
				"This invitation was sent to a different email address. Sign in with the invited account to accept it.",
		};
	}
	if (!session.user.emailVerified) {
		return {
			ok: false,
			status: 403,
			message:
				"Your email address is not verified yet. This server sends no email, so ask the company admin or server operator to verify your address, then open this invitation again.",
		};
	}
	return { ok: true, invitation };
}

function invitationPageHtml(options: {
	invitation: InvitationRow;
	email: string;
}): string {
	const role = options.invitation.role ?? "member";
	return `<main class="card" id="card">
  <p class="eyebrow">${APP_LABEL}</p>
  <h1>Accept invitation</h1>
  <p>Signed in as <strong>${escapeHtml(options.email)}</strong>.</p>
  <dl>
    <dt>Company</dt><dd>${escapeHtml(options.invitation.organizationName)}</dd>
    <dt>Company ID</dt><dd><code>${escapeHtml(options.invitation.organizationId)}</code></dd>
    <dt>Invited email</dt><dd>${escapeHtml(options.invitation.email)}</dd>
    <dt>Role</dt><dd>${escapeHtml(role)}</dd>
  </dl>
  <form method="post" action="/accept-invitation">
    <input type="hidden" name="invitationId" value="${escapeHtml(options.invitation.id)}">
    <button type="submit" class="primary">Accept invitation</button>
  </form>
  <p class="note">Accepting adds you to this company. The server sends no email; acceptance requires the signed-in account's verified email to match the invitation.</p>
  <p class="note"><a href="/companies">Your companies</a></p>
</main>`;
}

/** GET /accept-invitation?id=...: signed-in page that shows an invitation. */
export async function acceptInvitationPageResponse(
	request: Request,
	url: URL,
): Promise<Response> {
	const invitationId = url.searchParams.get("id")?.trim() ?? "";
	if (!invitationId) {
		return errorPage(
			request,
			400,
			"Invitation link incomplete",
			"This invitation link is incomplete",
			"Open the full invitation link again.",
		);
	}
	const session = await sessionFor(request);
	if (!session) {
		const next = `/accept-invitation?id=${encodeURIComponent(invitationId)}`;
		return redirectTo(`/sign-in?next=${encodeURIComponent(next)}`);
	}
	const checked = checkInvitationForSession(
		await loadInvitation(invitationId),
		session,
	);
	if (!checked.ok) {
		return errorPage(
			request,
			checked.status,
			"Invitation",
			checked.status === 403 ? "Forbidden" : "Invitation unavailable",
			checked.message,
		);
	}
	return htmlResponse(
		pageShell({
			title: `Accept invitation - ${APP_LABEL}`,
			body: invitationPageHtml({
				invitation: checked.invitation,
				email: session.user.email,
			}),
		}),
		200,
		request,
	);
}

/** POST /accept-invitation: accept a pending invitation for the signed-in user. */
export async function acceptInvitationResponse(
	request: Request,
	url: URL,
): Promise<Response> {
	if (!sameOriginOrAllowed(request, url)) {
		return errorPage(
			request,
			403,
			"Request refused",
			"Forbidden",
			"This invitation acceptance came from another site and was refused.",
		);
	}
	const session = await sessionFor(request);
	if (!session) {
		return errorPage(
			request,
			401,
			"Sign in required",
			"Sign in to accept this invitation",
			"Your browser session has expired. Open the invitation link again and sign in.",
		);
	}
	const form = await readForm(request);
	const invitationId = (form?.get("invitationId") ?? "").trim();
	const invitation = await loadInvitation(invitationId);
	const checked = checkInvitationForSession(invitation, session);
	if (!checked.ok) {
		return errorPage(
			request,
			checked.status,
			"Invitation",
			checked.status === 403 ? "Forbidden" : "Invitation unavailable",
			checked.message,
		);
	}

	try {
		await auth.api.acceptInvitation({
			headers: request.headers,
			body: { invitationId },
		});
	} catch {
		return errorPage(
			request,
			403,
			"Could not accept invitation",
			"This invitation could not be accepted",
			"It may already have been used, expired, or belong to a different email address. Ask a company admin for a new invitation.",
		);
	}

	const role = checked.invitation.role ?? "member";
	return htmlResponse(
		pageShell({
			title: `Invitation accepted - ${APP_LABEL}`,
			body: `<main class="card" id="card">
  <p class="eyebrow">${APP_LABEL}</p>
  <h1>You joined ${escapeHtml(checked.invitation.organizationName)}</h1>
  <p>You are now a <strong>${escapeHtml(role)}</strong> of <strong>${escapeHtml(checked.invitation.organizationName)}</strong> (<code>${escapeHtml(checked.invitation.organizationId)}</code>), and this browser session's active company is set to it.</p>
  <p>Reconnect your AI app and sign in again so its next token speaks for the new company.</p>
  <p><a href="/companies">Choose a company</a> &middot; <a href="/">Back to the server page</a></p>
  <p class="note">The server sent no email. In this demo only a signed-in account whose verified email matches the invitation can accept it.</p>
</main>`,
		}),
		200,
		request,
	);
}
