import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { auth } from "./auth";

/**
 * Response headers for every HTML page this Worker serves itself. The CSP
 * blocks every external resource (including images such as a client's
 * logo_uri); only our inline stylesheet/script and same-origin fetch are
 * allowed. All dynamic values are HTML-escaped before they reach the page.
 */
const PAGE_HEADERS: Record<string, string> = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"content-security-policy":
		"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
	// `same-origin` (not `no-referrer`): browsers send `Origin: null` on form
	// POSTs when the policy is `no-referrer`, which breaks our same-origin form
	// guard. `same-origin` keeps the real Origin on our own forms and still
	// sends no referrer to other sites (external links also use noreferrer).
	"referrer-policy": "same-origin",
	"x-content-type-options": "nosniff",
	"x-frame-options": "DENY",
};

const PAGE_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; padding: 32px 16px; min-height: 100vh; background: #f5f8fc; color: #12263a;
	font: 16px/1.55 "Segoe UI", Arial, Helvetica, sans-serif; display: flex; align-items: flex-start; justify-content: center; }
main.card { width: 100%; max-width: 540px; background: #fff; border: 1px solid #c9d9ec; border-radius: 14px;
	padding: 28px 30px; box-shadow: 0 6px 24px rgba(15, 61, 115, 0.06); }
.eyebrow { margin: 0 0 4px; color: #0e6fb8; font-size: 13px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
h1 { margin: 0 0 10px; font-size: 24px; line-height: 1.25; overflow-wrap: anywhere; }
h2 { margin: 22px 0 8px; font-size: 16px; }
p { margin: 0 0 14px; }
code { font-family: Consolas, "Courier New", monospace; background: #eef4fb; padding: 1px 6px; border-radius: 5px;
	font-size: 0.92em; overflow-wrap: anywhere; }
a { color: #0b5cad; }
label { display: block; margin: 12px 0 4px; font-weight: 600; font-size: 14px; }
input[type=email], input[type=password], input[type=text] { width: 100%; padding: 10px 12px; border: 1px solid #b9cbe0;
	border-radius: 8px; font: inherit; color: inherit; background: #fff; }
input:focus { outline: 2px solid #7db4e6; outline-offset: 1px; border-color: #4d94d6; }
button { font: inherit; font-weight: 600; padding: 10px 18px; border-radius: 8px; border: 1px solid #b9cbe0;
	background: #fff; color: #12263a; cursor: pointer; }
button.primary { background: #0f6fbd; border-color: #0f6fbd; color: #fff; }
button:hover:not(:disabled) { filter: brightness(0.97); }
button:disabled { opacity: .6; cursor: default; }
.actions { display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap; }
.form { margin-top: 6px; }
.form button { margin-top: 16px; width: 100%; }
.divider { border: 0; border-top: 1px solid #e3ecf6; margin: 24px 0 4px; }
.error { margin: 14px 0 0; padding: 10px 12px; border-radius: 8px; background: #fdecec; color: #8a1c1c;
	border: 1px solid #f3c4c4; }
.note { color: #5a6b7e; font-size: 14px; margin-bottom: 0; }
dl { margin: 0 0 4px; display: grid; grid-template-columns: max-content 1fr; gap: 6px 12px; font-size: 15px; }
dt { color: #4a5e72; font-weight: 600; }
dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
ul { margin: 0 0 12px; padding-left: 20px; }
li { margin-bottom: 4px; }
`.trim();

export function escapeHtml(value: unknown): string {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/** Collapse control characters and cap the length of a label for display. */
function cleanLabel(value: unknown, maxLength: number): string {
	return String(value ?? "")
		.replace(/[\u0000-\u001f\u007f]+/g, " ")
		.trim()
		.slice(0, maxLength);
}

export function pageShell(options: {
	title: string;
	body: string;
	script?: string;
	oauthQuery?: string;
	next?: string;
}): string {
	const queryAttribute =
		options.oauthQuery !== undefined
			? ` data-oauth-query="${escapeHtml(options.oauthQuery)}"`
			: "";
	const nextAttribute =
		options.next !== undefined
			? ` data-next="${escapeHtml(options.next)}"`
			: "";
	const script = options.script ? `\n<script>\n${options.script}\n</script>` : "";
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${escapeHtml(options.title)}</title>
<style>
${PAGE_CSS}
</style>
</head>
<body${queryAttribute}${nextAttribute}>
${options.body}${script}
</body>
</html>`;
}

export function htmlResponse(
	html: string,
	status: number,
	request?: Request,
): Response {
	return new Response(request?.method === "HEAD" ? null : html, {
		status,
		headers: PAGE_HEADERS,
	});
}

export function messagePage(options: {
	title: string;
	heading: string;
	message: string;
}): string {
	return pageShell({
		title: options.title,
		body: `<main class="card" id="card">
  <p class="eyebrow">learn-mcp-step-07</p>
  <h1>${escapeHtml(options.heading)}</h1>
  <p>${escapeHtml(options.message)}</p>
  <p class="note"><a href="/">Back to the server page</a></p>
</main>`,
	});
}

function hasSignature(query: string): boolean {
	return new URLSearchParams(query).has("sig");
}

/**
 * Sign-in / sign-up page. When the OAuth provider sends the browser here it
 * appends a signed query (`sig`, `exp`, `ba_iat`, `ba_param`, ...). We verify
 * that signature before rendering and pass the exact signed query back as
 * `oauth_query` on the sign-in/sign-up request so the OAuth provider can
 * resume authorization after the session cookie is set.
 */
export async function signInPageResponse(
	request: Request,
	url: URL,
): Promise<Response> {
	const rawQuery = url.search.startsWith("?")
		? url.search.slice(1)
		: url.search;
	let oauthQuery: string | undefined;

	if (rawQuery && hasSignature(rawQuery)) {
		const secret = (await auth.$context).secret;
		if (!(await verifyOAuthQueryParams(rawQuery, secret))) {
			return htmlResponse(
				messagePage({
					title: "Sign-in link expired",
					heading: "This sign-in link is invalid or has expired",
					message:
						"Return to your AI app and start connecting again so it can send you a fresh link.",
				}),
				400,
				request,
			);
		}
		oauthQuery = rawQuery;
	}

	const intro = oauthQuery
		? "Sign in to finish connecting your AI app to your sales data."
		: "Sign in to your sales data server.";
	const requestedNext = url.searchParams.get("next");
	const next =
		requestedNext &&
		requestedNext.startsWith("/") &&
		!requestedNext.startsWith("//") &&
		!requestedNext.includes("\\") &&
		!/[\u0000-\u001f\u007f]/.test(requestedNext) &&
		requestedNext.length <= 500
			? requestedNext
			: undefined;

	const script = `
(function () {
	"use strict";
	var oauthQuery = document.body.getAttribute("data-oauth-query") || "";
	var next = document.body.getAttribute("data-next") || "";
	var message = document.getElementById("message");
	var forms = [
		document.getElementById("sign-in-form"),
		document.getElementById("sign-up-form")
	];

	function showMessage(text) {
		message.textContent = text;
		message.hidden = false;
	}
	function clearMessage() {
		message.hidden = true;
		message.textContent = "";
	}
	function setBusy(busy) {
		for (var i = 0; i < forms.length; i++) {
			var buttons = forms[i].querySelectorAll("button");
			for (var j = 0; j < buttons.length; j++) buttons[j].disabled = busy;
		}
	}
	function navigate(url) {
		try {
			var target = new URL(url, window.location.origin);
			if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error("unsupported redirect");
			window.location.assign(target.href);
		} catch (error) {
			showMessage("The sign-in service returned an unexpected destination. Return to your app and try connecting again.");
		}
	}
	function showSignedIn(email) {
		var card = document.getElementById("card");
		while (card.firstChild) card.removeChild(card.firstChild);
		var eyebrow = document.createElement("p");
		eyebrow.className = "eyebrow";
		eyebrow.textContent = "learn-mcp-step-07";
		var heading = document.createElement("h1");
		heading.textContent = "You are signed in";
		var text = document.createElement("p");
		text.textContent = email
			? "Signed in as " + email + ". You can close this tab and return to your app."
			: "You can close this tab and return to your app.";
		card.appendChild(eyebrow);
		card.appendChild(heading);
		card.appendChild(text);
	}
	async function submit(path, payload) {
		clearMessage();
		setBusy(true);
		try {
			if (oauthQuery) payload.oauth_query = oauthQuery;
			var response = await fetch(path, {
				method: "POST",
				headers: { "content-type": "application/json", "accept": "application/json" },
				credentials: "same-origin",
				body: JSON.stringify(payload)
			});
			var data = await response.json().catch(function () { return {}; });
			if (!response.ok) {
				showMessage(data.message || data.error_description || "That did not work. Check your details and try again.");
				return;
			}
			if (data && data.redirect && typeof data.url === "string") {
				navigate(data.url);
				return;
			}
			if (!oauthQuery && next) {
				navigate(next);
				return;
			}
			showSignedIn(data && data.user && data.user.email ? String(data.user.email) : "");
		} catch (error) {
			showMessage("Could not reach the sign-in service. Check your connection and try again.");
		} finally {
			setBusy(false);
		}
	}
	forms[0].addEventListener("submit", function (event) {
		event.preventDefault();
		var form = event.currentTarget;
		if (!form.reportValidity()) return;
		submit("/api/auth/sign-in/email", {
			email: form.elements.email.value.trim(),
			password: form.elements.password.value
		});
	});
	forms[1].addEventListener("submit", function (event) {
		event.preventDefault();
		var form = event.currentTarget;
		if (!form.reportValidity()) return;
		submit("/api/auth/sign-up/email", {
			name: form.elements.name.value.trim(),
			email: form.elements.email.value.trim(),
			password: form.elements.password.value
		});
	});
})();`;

	return htmlResponse(
		pageShell({
			title: "Sign in - learn-mcp-step-07",
			oauthQuery,
			next,
			script,
			body: `<main class="card" id="card">
  <p class="eyebrow">learn-mcp-step-07</p>
  <h1>Sign in or create your account</h1>
  <p>${escapeHtml(intro)}</p>
  <p id="message" class="error" role="alert" hidden></p>
  <form id="sign-in-form" class="form">
    <h2>Sign in</h2>
    <label for="signin-email">Email</label>
    <input id="signin-email" name="email" type="email" autocomplete="email" required>
    <label for="signin-password">Password</label>
    <input id="signin-password" name="password" type="password" autocomplete="current-password" required>
    <button type="submit" class="primary">Sign in</button>
  </form>
  <hr class="divider">
  <form id="sign-up-form" class="form">
    <h2>Create an account</h2>
    <label for="signup-name">Name</label>
    <input id="signup-name" name="name" type="text" autocomplete="name" required maxlength="80">
    <label for="signup-email">Email</label>
    <input id="signup-email" name="email" type="email" autocomplete="email" required>
    <label for="signup-password">Password (at least 8 characters)</label>
    <input id="signup-password" name="password" type="password" autocomplete="new-password" required minlength="8">
    <button type="submit" class="primary">Create account</button>
  </form>
  <p class="note">Your first sign-in creates a personal company and makes you its admin. Your company's sales data is visible only to your own company.</p>
</main>`,
		}),
		200,
		request,
	);
}

const SCOPE_DESCRIPTIONS: Record<string, string> = {
	openid: "Confirm which account you are signed in with",
	profile: "Share your basic profile (your name)",
	email: "Share your email address",
	offline_access:
		"Stay connected with a refresh token, so you do not have to sign in again",
};

/**
 * A redirect URI is shown by host for web callbacks, or whole for private-use
 * schemes (desktop/mobile apps), so a person can recognise where the code goes.
 * It is never rendered as a link.
 */
export function describeRedirectUri(redirectUri: string): string {
	try {
		const parsed = new URL(redirectUri);
		if (parsed.protocol === "https:" || parsed.protocol === "http:") {
			return parsed.host;
		}
	} catch {
		// fall through and show the raw value
	}
	return redirectUri;
}

/** For a Client ID Metadata Document URL, show the host; otherwise the id. */
export function describeClientId(clientId: string): string {
	try {
		const parsed = new URL(clientId);
		if (parsed.protocol === "https:") return parsed.host;
	} catch {
		// opaque client id (for example a registered client)
	}
	return clientId;
}

/** Names from the OIDC `claims` request parameter's `userinfo` member. */
export function parseUserInfoClaimNames(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return [];
		}
		const userinfo = (parsed as { userinfo?: unknown }).userinfo;
		if (
			!userinfo ||
			typeof userinfo !== "object" ||
			Array.isArray(userinfo)
		) {
			return [];
		}
		return Object.keys(userinfo)
			.filter((name) => name.length > 0 && name.length <= 64)
			.slice(0, 20);
	} catch {
		return [];
	}
}

function safeHttpsLink(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "https:") return undefined;
	return `<a href="${escapeHtml(parsed.href)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(parsed.host)}</a>`;
}

export type ConsentPageInput = {
	oauthQuery: string;
	clientName: string;
	clientId: string;
	clientUri?: string;
	redirectUri?: string;
	scopes: string[];
	userInfoClaims: string[];
	email?: string;
};

/**
 * Consent page. Everything that came from the client (name, id, URIs, scopes,
 * claims) is untrusted display text: it is escaped, URLs are shown as host or
 * code (never as images or script), and no "verified" badge is shown.
 */
export function consentPage(input: ConsentPageInput): string {
	const clientName = cleanLabel(input.clientName, 80) || "Unnamed app";
	const clientIdText = cleanLabel(describeClientId(input.clientId), 120);
	const website = safeHttpsLink(input.clientUri);
	const redirectUri = input.redirectUri
		? cleanLabel(describeRedirectUri(input.redirectUri), 160)
		: undefined;

	const scopeItems = input.scopes.length
		? input.scopes
				.map((scope) => {
					const description = SCOPE_DESCRIPTIONS[scope];
					return description
						? `<li>${escapeHtml(description)} <code>${escapeHtml(scope)}</code></li>`
						: `<li>Use the access granted by <code>${escapeHtml(scope)}</code></li>`;
				})
				.join("")
		: "<li>Sign in with your account. The app did not ask for any extra scopes.</li>";

	const claims = input.userInfoClaims.length
		? `<p>It also asks to share these account details: ${input.userInfoClaims
				.map((name) => `<code>${escapeHtml(name)}</code>`)
				.join(", ")}.</p>`
		: "";

	const signedInAs = input.email
		? `Signed in as <strong>${escapeHtml(input.email)}</strong>. `
		: "";

	const script = `
(function () {
	"use strict";
	var oauthQuery = document.body.getAttribute("data-oauth-query") || "";
	var message = document.getElementById("message");
	var allow = document.getElementById("allow-button");
	var deny = document.getElementById("deny-button");

	function showMessage(text) {
		message.textContent = text;
		message.hidden = false;
	}
	function setBusy(busy) {
		allow.disabled = busy;
		deny.disabled = busy;
	}
	function navigate(url) {
		try {
			var target = new URL(url, window.location.origin);
			if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error("unsupported redirect");
			window.location.assign(target.href);
		} catch (error) {
			showMessage("The service returned an unexpected destination. Return to your app and try connecting again.");
		}
	}
	async function decide(accept) {
		message.hidden = true;
		setBusy(true);
		try {
			var response = await fetch("/api/auth/oauth2/consent", {
				method: "POST",
				headers: { "content-type": "application/json", "accept": "application/json" },
				credentials: "same-origin",
				body: JSON.stringify({ accept: accept, oauth_query: oauthQuery })
			});
			var data = await response.json().catch(function () { return {}; });
			if (!response.ok) {
				showMessage(data.message || data.error_description || data.error || "Could not complete the request. Return to your app and try connecting again.");
				return;
			}
			if (data && data.redirect && typeof data.url === "string") {
				navigate(data.url);
				return;
			}
			showMessage("Could not complete the request. Return to your app and try connecting again.");
		} catch (error) {
			showMessage("Could not reach the service. Check your connection and try again.");
		} finally {
			setBusy(false);
		}
	}
	allow.addEventListener("click", function () { decide(true); });
	deny.addEventListener("click", function () { decide(false); });
})();`;

	return pageShell({
		title: `Allow ${clientName} to connect?`,
		oauthQuery: input.oauthQuery,
		script,
		body: `<main class="card" id="card">
  <p class="eyebrow">Connection request</p>
  <h1>Allow ${escapeHtml(clientName)} to connect?</h1>
  <p>This app wants to connect to your sales data on <strong>learn-mcp-step-07</strong>.</p>
  <dl>
    <dt>App</dt><dd>${escapeHtml(clientName)}</dd>
    <dt>Identified by</dt><dd><code>${escapeHtml(clientIdText)}</code></dd>${
			website ? `\n    <dt>Website</dt><dd>${website}</dd>` : ""
		}${
			redirectUri
				? `\n    <dt>Sends you back to</dt><dd><code>${escapeHtml(redirectUri)}</code></dd>`
				: ""
		}
  </dl>
  <h2>What it is asking for</h2>
  <ul>${scopeItems}</ul>
  ${claims ? `${claims}\n  ` : ""}<p>If you choose Allow, this app can use your sign-in to read your own company's sales data. If you do not recognise it, choose Deny.</p>
  <p id="message" class="error" role="alert" hidden></p>
  <div class="actions">
    <button id="allow-button" class="primary" type="button">Allow</button>
    <button id="deny-button" type="button">Deny</button>
  </div>
  <p class="note">${signedInAs}You can also go back to your app and connect again to use a different account.</p>
</main>`,
	});
}

function errorStatus(error: unknown): number | undefined {
	if (!error || typeof error !== "object") return undefined;
	const candidate = error as { status?: unknown; statusCode?: unknown };
	if (typeof candidate.statusCode === "number") return candidate.statusCode;
	if (candidate.status === "NOT_FOUND") return 404;
	if (candidate.status === "UNAUTHORIZED") return 401;
	if (candidate.status === "BAD_REQUEST") return 400;
	return undefined;
}

/**
 * Consent page handler. The query on this page is the signed authorization
 * query from the OAuth provider; we verify it before rendering anything from
 * it, require a signed-in session, and load public client fields through the
 * OAuth provider (which also resolves Client ID Metadata Documents).
 */
export async function consentPageResponse(
	request: Request,
	url: URL,
): Promise<Response> {
	const rawQuery = url.search.startsWith("?")
		? url.search.slice(1)
		: url.search;
	const secret = (await auth.$context).secret;

	if (
		!rawQuery ||
		!hasSignature(rawQuery) ||
		!(await verifyOAuthQueryParams(rawQuery, secret))
	) {
		return htmlResponse(
			messagePage({
				title: "Connection request expired",
				heading: "This connection request is invalid or has expired",
				message:
					"Return to your AI app and start connecting again so it can send you a fresh request.",
			}),
			400,
			request,
		);
	}

	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		// Session expired or cookie missing: sign in again and resume with the
		// same signed query. The consent page is reached again afterwards.
		return new Response(null, {
			status: 302,
			headers: {
				location: `/sign-in?${rawQuery}`,
				"cache-control": "no-store",
				"referrer-policy": "no-referrer",
			},
		});
	}

	const params = new URLSearchParams(rawQuery);
	const clientId = params.get("client_id") ?? "";
	if (!clientId) {
		return htmlResponse(
			messagePage({
				title: "Connection request invalid",
				heading: "This connection request is missing its app",
				message: "Return to your AI app and start connecting again.",
			}),
			400,
			request,
		);
	}

	let client: { client_name?: string; client_uri?: string } | undefined;
	try {
		client = await auth.api.getOAuthClientPublic({
			query: { client_id: clientId },
			headers: request.headers,
		});
	} catch (error) {
		const status = errorStatus(error);
		if (status === 404) {
			return htmlResponse(
				messagePage({
					title: "App not found",
					heading: "This app is not recognised",
					message:
						"The app that sent you here is unknown or has been turned off. Return to your AI app and start connecting again.",
				}),
				404,
				request,
			);
		}
		if (status === 401) {
			return new Response(null, {
				status: 302,
				headers: {
					location: `/sign-in?${rawQuery}`,
					"cache-control": "no-store",
					"referrer-policy": "no-referrer",
				},
			});
		}
		console.error("Consent page could not load the OAuth client", error);
		return htmlResponse(
			messagePage({
				title: "Something went wrong",
				heading: "We could not load this connection request",
				message:
					"Please wait a moment, then return to your AI app and start connecting again.",
			}),
			500,
			request,
		);
	}

	const scopes = (params.get("scope") ?? "").split(/\s+/).filter(Boolean);
	const html = consentPage({
		oauthQuery: rawQuery,
		clientName: client?.client_name ?? "",
		clientId,
		clientUri: client?.client_uri,
		redirectUri: params.get("redirect_uri") ?? undefined,
		scopes,
		userInfoClaims: parseUserInfoClaimNames(params.get("claims")),
		email: session.user.email,
	});
	return htmlResponse(html, 200, request);
}
