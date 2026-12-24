import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { expect } from "vitest";

export const BASE_URL = "https://example.com";
export const MCP_URL = `${BASE_URL}/mcp`;
export const ISSUER = `${BASE_URL}/api/auth`;
export const PROTOCOL_VERSION = "2026-07-28";
export const DEFAULT_PASSWORD = "correct-horse-battery";

export const MCP_META = {
	"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
	"io.modelcontextprotocol/clientCapabilities": {},
};

export type JsonRpcResponse = {
	jsonrpc: string;
	id: number | string | null;
	result?: {
		content?: Array<{ type: string; text?: string }>;
		structuredContent?: Record<string, unknown>;
		isError?: boolean;
		tools?: Array<{
			name: string;
			description?: string;
			annotations?: Record<string, boolean>;
			inputSchema?: Record<string, unknown>;
		}>;
		resources?: Array<{
			uri: string;
			name: string;
			description?: string;
			mimeType?: string;
		}>;
		resourceTemplates?: Array<{
			uriTemplate: string;
			name: string;
			description?: string;
			mimeType?: string;
		}>;
		contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
		prompts?: Array<{
			name: string;
			title?: string;
			description?: string;
			arguments?: Array<{ name: string; description?: string; required?: boolean }>;
		}>;
		messages?: Array<{
			role: string;
			content: { type: string; text?: string };
		}>;
	};
	error?: { code: number; message: string };
};

/** A tiny browser: keeps cookies and does not follow redirects automatically. */
export class Browser {
	readonly cookies = new Map<string, string>();

	async fetch(pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
		const url = new URL(pathOrUrl, BASE_URL).href;
		const headers = new Headers(init.headers);
		if (this.cookies.size && !headers.has("cookie")) {
			headers.set(
				"cookie",
				[...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
			);
		}
		const response = await SELF.fetch(url, {
			...init,
			headers,
			redirect: init.redirect ?? "manual",
		});
		for (const cookie of response.headers.getSetCookie()) {
			const [pair] = cookie.split(";");
			const eq = pair.indexOf("=");
			if (eq > 0) {
				const name = pair.slice(0, eq).trim();
				const value = pair.slice(eq + 1).trim();
				if (/max-age=0/i.test(cookie)) this.cookies.delete(name);
				else this.cookies.set(name, value);
			}
		}
		return response;
	}

	async postJson(path: string, body: unknown, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set("content-type", "application/json");
		headers.set("accept", "application/json");
		headers.set("origin", BASE_URL);
		return this.fetch(path, {
			...init,
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
	}

	/** Submit an HTML form the way a browser does (same-origin POST). */
	async postForm(
		path: string,
		fields: Record<string, string>,
		init: RequestInit = {},
	): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set("content-type", "application/x-www-form-urlencoded");
		if (!headers.has("accept")) headers.set("accept", "text/html");
		if (!headers.has("origin")) headers.set("origin", BASE_URL);
		return this.fetch(path, {
			...init,
			method: "POST",
			headers,
			body: new URLSearchParams(fields).toString(),
		});
	}
}

/** Promote or demote a company's tenant registry row (control plane, D1). */
export async function setTenantTier(
	orgId: string,
	tier: "shared" | "enterprise",
): Promise<void> {
	const binding =
		tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
	await env.AUTH_DB.prepare(
		"UPDATE tenants SET tier = ?, database_binding = ? WHERE org_id = ?",
	)
		.bind(tier, binding, orgId)
		.run();
}

/** Simulate an operator marking an account's email address verified. */
export async function markEmailVerified(userId: string): Promise<void> {
	await env.AUTH_DB.prepare("UPDATE user SET emailVerified = 1 WHERE id = ?")
		.bind(userId)
		.run();
}

/** Add a membership row directly (for negative tests that skip invitations). */
export async function addMembership(
	orgId: string,
	userId: string,
	role: "admin" | "member",
): Promise<string> {
	const id = crypto.randomUUID();
	await env.AUTH_DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
	)
		.bind(id, orgId, userId, role, new Date().toISOString())
		.run();
	return id;
}

export type TestUser = {
	email: string;
	password: string;
	userId: string;
	browser: Browser;
};

export async function signUp(
	email = `user-${crypto.randomUUID()}@example.com`,
	name = "Test User",
): Promise<TestUser> {
	const browser = new Browser();
	const response = await browser.postJson("/api/auth/sign-up/email", {
		email,
		password: DEFAULT_PASSWORD,
		name,
	});
	const text = await response.text();
	expect(response.status, `sign-up failed: ${text}`).toBe(200);
	const body = JSON.parse(text) as { user?: { id: string } };
	expect(body.user?.id).toBeTruthy();
	return { email, password: DEFAULT_PASSWORD, userId: body.user!.id, browser };
}

export async function signIn(user: TestUser): Promise<Browser> {
	const browser = new Browser();
	const response = await browser.postJson("/api/auth/sign-in/email", {
		email: user.email,
		password: user.password,
	});
	const text = await response.text();
	expect(response.status, `sign-in failed: ${text}`).toBe(200);
	return browser;
}

export type TestClient = {
	clientId: string;
	redirectUri: string;
	scope: string;
};

export async function createOAuthClient(
	browser: Browser,
	overrides: Record<string, unknown> = {},
): Promise<TestClient> {
	const redirectUri = "https://client.example/callback";
	const scope = "openid profile email offline_access";
	const response = await browser.postJson("/api/auth/oauth2/create-client", {
		redirect_uris: [redirectUri],
		client_name: "Test Client",
		client_uri: "https://client.example",
		token_endpoint_auth_method: "none",
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		scope,
		...overrides,
	});
	const text = await response.text();
	expect(response.status, `create-client failed: ${text}`).toBe(201);
	const body = JSON.parse(text) as { client_id: string };
	expect(body.client_id).toBeTruthy();
	return { clientId: body.client_id, redirectUri, scope };
}

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeJwtPayload(token: string): Record<string, unknown> {
	const part = token.split(".")[1] ?? "";
	const padded = part.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

export type Pkce = { verifier: string; challenge: string };

export async function makePkce(): Promise<Pkce> {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export function authorizationUrl(options: {
	client: TestClient;
	pkce: Pkce;
	scope?: string;
	resource?: string;
	state?: string;
}): { url: URL; state: string } {
	const state = options.state ?? `state-${crypto.randomUUID()}`;
	const url = new URL("/api/auth/oauth2/authorize", BASE_URL);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", options.client.clientId);
	url.searchParams.set("redirect_uri", options.client.redirectUri);
	url.searchParams.set("scope", options.scope ?? options.client.scope);
	url.searchParams.set("state", state);
	url.searchParams.set("code_challenge", options.pkce.challenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set(
		"resource",
		options.resource ?? MCP_URL,
	);
	return { url, state };
}

export async function exchangeAuthorizationCode(options: {
	client: TestClient;
	code: string;
	verifier: string;
}): Promise<TokenSet> {
	const tokenBody = new URLSearchParams({
		grant_type: "authorization_code",
		code: options.code,
		redirect_uri: options.client.redirectUri,
		client_id: options.client.clientId,
		code_verifier: options.verifier,
	});
	const tokenResponse = await new Browser().fetch("/api/auth/oauth2/token", {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			accept: "application/json",
		},
		body: tokenBody.toString(),
	});
	const tokenText = await tokenResponse.text();
	expect(tokenResponse.status, `token request failed: ${tokenText}`).toBe(200);
	const tokens = JSON.parse(tokenText) as {
		access_token: string;
		refresh_token?: string;
		id_token?: string;
		scope?: string;
	};
	expect(tokens.access_token).toBeTruthy();
	return {
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token,
		idToken: tokens.id_token,
		scope: tokens.scope,
		claims: decodeJwtPayload(tokens.access_token),
	};
}

export async function refreshAccessToken(options: {
	client: TestClient;
	refreshToken: string;
}): Promise<TokenSet> {
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: options.refreshToken,
		client_id: options.client.clientId,
	});
	const response = await new Browser().fetch("/api/auth/oauth2/token", {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			accept: "application/json",
		},
		body: body.toString(),
	});
	const text = await response.text();
	expect(response.status, `refresh failed: ${text}`).toBe(200);
	const tokens = JSON.parse(text) as {
		access_token: string;
		refresh_token?: string;
		id_token?: string;
		scope?: string;
	};
	expect(tokens.access_token).toBeTruthy();
	return {
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token,
		idToken: tokens.id_token,
		scope: tokens.scope,
		claims: decodeJwtPayload(tokens.access_token),
	};
}

export type TokenSet = {
	accessToken: string;
	refreshToken?: string;
	idToken?: string;
	claims: Record<string, unknown>;
	scope?: string;
};

/**
 * Runs the browser side of the OAuth flow the way Claude/ChatGPT do:
 * authorize endpoint -> sign-in page if needed -> consent page -> callback code.
 */
export async function consentAndExchange(options: {
	client: TestClient;
	user: TestUser;
	browser: Browser;
	/** Signed query from the /consent URL. */
	consentQuery: string;
	pkce: Pkce;
	state: string;
}): Promise<TokenSet> {
	const { client, browser, consentQuery, pkce, state } = options;
	const consentResponse = await browser.postJson("/api/auth/oauth2/consent", {
		accept: true,
		oauth_query: consentQuery,
	});
	const consentText = await consentResponse.text();
	expect(consentResponse.status, `consent failed: ${consentText}`).toBe(200);
	const body = JSON.parse(consentText) as { redirect?: boolean; url?: string };
	expect(body.redirect, `consent did not redirect: ${consentText}`).toBe(true);
	expect(body.url, `consent returned no url: ${consentText}`).toBeTruthy();
	const callbackUrl = new URL(body.url!, BASE_URL);
	expect(
		`${callbackUrl.origin}${callbackUrl.pathname}`,
		`unexpected redirect after authorization: ${callbackUrl.href}`,
	).toBe(client.redirectUri);
	expect(callbackUrl.searchParams.get("state")).toBe(state);
	const code = callbackUrl.searchParams.get("code");
	expect(code, `no authorization code in ${callbackUrl.href}`).toBeTruthy();
	return exchangeAuthorizationCode({ client, code: code!, verifier: pkce.verifier });
}

export async function beginConsent(options: {
	client: TestClient;
	user: TestUser;
	browser: Browser;
}): Promise<{ consentUrl: URL; pkce: Pkce; state: string }> {
	const pkce = await makePkce();
	const { url, state } = authorizationUrl({ client: options.client, pkce });
	const authorizeResponse = await options.browser.fetch(url.href, {
		headers: { accept: "text/html,application/xhtml+xml" },
	});
	let next: URL;
	if (authorizeResponse.status === 302) {
		next = new URL(authorizeResponse.headers.get("location")!, BASE_URL);
	} else {
		const body = (await authorizeResponse.json()) as { url: string };
		next = new URL(body.url, BASE_URL);
	}
	if (next.pathname === "/sign-in") {
		const signInResponse = await options.browser.postJson("/api/auth/sign-in/email", {
			email: options.user.email,
			password: options.user.password,
			oauth_query: next.search.slice(1),
		});
		const text = await signInResponse.text();
		expect(signInResponse.status, `sign-in failed: ${text}`).toBe(200);
		const body = JSON.parse(text) as { redirect?: boolean; url?: string };
		expect(body.redirect).toBe(true);
		next = new URL(body.url!, BASE_URL);
	}
	expect(next.pathname).toBe("/consent");
	return { consentUrl: next, pkce, state };
}

export async function authorizeAndExchange(options: {
	client: TestClient;
	user: TestUser;
	browser?: Browser;
	scope?: string;
	resource?: string;
	state?: string;
}): Promise<TokenSet> {
	const { client, user } = options;
	const browser = options.browser ?? (await signIn(user));
	const pkce = await makePkce();
	const { url: authorizeUrl, state } = authorizationUrl({
		client,
		pkce,
		scope: options.scope,
		resource: options.resource,
		state: options.state,
	});

	const authorizeResponse = await browser.fetch(authorizeUrl.href, {
		headers: { accept: "text/html,application/xhtml+xml" },
	});
	const authorizeText = await authorizeResponse.text();
	expect(
		[302, 200].includes(authorizeResponse.status),
		`authorize failed (${authorizeResponse.status}): ${authorizeText}`,
	).toBe(true);

	let nextUrl: string;
	const authorizeLocation = authorizeResponse.headers.get("location");
	if (authorizeLocation) {
		nextUrl = new URL(authorizeLocation, BASE_URL).href;
	} else {
		const parsed = JSON.parse(authorizeText) as { url?: string };
		expect(parsed.url, `authorize returned no url: ${authorizeText}`).toBeTruthy();
		nextUrl = new URL(parsed.url!, BASE_URL).href;
	}

	// If the authorization endpoint sent us to the sign-in page, sign in and
	// let the OAuth provider resume the request (as the browser page does).
	let next = new URL(nextUrl);
	if (next.pathname === "/sign-in") {
		const oauthQuery = next.search.slice(1);
		const signInResponse = await browser.postJson("/api/auth/sign-in/email", {
			email: user.email,
			password: user.password,
			oauth_query: oauthQuery,
		});
		const signInText = await signInResponse.text();
		expect(
			signInResponse.status,
			`sign-in with oauth_query failed: ${signInText}`,
		).toBe(200);
		const body = JSON.parse(signInText) as { redirect?: boolean; url?: string };
		expect(body.redirect, `sign-in did not redirect: ${signInText}`).toBe(true);
		expect(body.url, `sign-in returned no url: ${signInText}`).toBeTruthy();
		next = new URL(body.url!, BASE_URL);
	}

	if (next.pathname === "/consent") {
		return consentAndExchange({
			client,
			user,
			browser,
			consentQuery: next.search.slice(1),
			pkce,
			state,
		});
	}

	const callbackUrl = next;
	expect(
		`${callbackUrl.origin}${callbackUrl.pathname}`,
		`unexpected redirect after authorization: ${callbackUrl.href}`,
	).toBe(client.redirectUri);
	expect(callbackUrl.searchParams.get("state")).toBe(state);
	const code = callbackUrl.searchParams.get("code");
	expect(code, `no authorization code in ${callbackUrl.href}`).toBeTruthy();
	return exchangeAuthorizationCode({ client, code: code!, verifier: pkce.verifier });
}

export type McpCaller = {
	token: string;
	userId: string;
	orgId: string;
};

export type CallerSetup = {
	user: TestUser;
	client: TestClient;
	browser: Browser;
	tokens: TokenSet;
	caller: McpCaller;
};

export async function createCaller(
	options: {
		email?: string;
		name?: string;
		clientOverrides?: Record<string, unknown>;
		/** Use a fresh browser for authorization, exercising the sign-in resume path. */
		browser?: Browser;
	} = {},
): Promise<CallerSetup> {
	const user = await signUp(options.email, options.name);
	const client = await createOAuthClient(user.browser, options.clientOverrides);
	const browser = options.browser ?? user.browser;
	const tokens = await authorizeAndExchange({ client, user, browser });
	const userId = String(tokens.claims.sub);
	const orgId = String(tokens.claims.orgId);
	expect(userId).toBe(user.userId);
	expect(orgId).toBeTruthy();
	return {
		user,
		client,
		browser,
		tokens,
		caller: { token: tokens.accessToken, userId, orgId },
	};
}

let nextRpcId = 1;

export async function rpcWithToken(
	caller: McpCaller | string,
	method: string,
	params: Record<string, unknown> = {},
): Promise<{ status: number; body: JsonRpcResponse; headers: Headers }> {
	const token = typeof caller === "string" ? caller : caller.token;
	const headers: Record<string, string> = {
		authorization: `Bearer ${token}`,
		"content-type": "application/json",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
	};
	if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
	if (method === "resources/read" && typeof params.uri === "string") {
		headers["Mcp-Name"] = params.uri;
	}
	const response = await SELF.fetch(MCP_URL, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: nextRpcId++,
			method,
			params: { ...params, _meta: MCP_META },
		}),
	});
	const text = await response.text();
	let body: JsonRpcResponse;
	try {
		body = JSON.parse(text) as JsonRpcResponse;
	} catch {
		throw new Error(`Non-JSON response (${response.status}): ${text.slice(0, 400)}`);
	}
	return { status: response.status, body, headers: response.headers };
}

export async function callTool(
	caller: McpCaller,
	name: string,
	args: Record<string, unknown>,
): Promise<JsonRpcResponse["result"]> {
	const { status, body } = await rpcWithToken(caller, "tools/call", {
		name,
		arguments: args,
	});
	expect(status, `tool ${name} failed: ${JSON.stringify(body)}`).toBe(200);
	return body.result;
}
