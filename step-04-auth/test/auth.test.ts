import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	BASE_URL,
	Browser,
	ISSUER,
	MCP_META,
	MCP_URL,
	authorizationUrl,
	authorizeAndExchange,
	beginConsent,
	callTool,
	createCaller,
	createNote,
	createOAuthClient,
	makePkce,
	refreshAccessToken,
	rpcWithToken,
	signUp,
	type JsonRpcResponse,
} from "./helpers";
import {
	consentPage,
	describeClientId,
	describeRedirectUri,
	escapeHtml,
	messagePage,
	parseUserInfoClaimNames,
} from "../src/pages";

describe("OAuth discovery", () => {
	it("publishes protected-resource metadata that names /mcp and the auth server", async () => {
		for (const path of [
			"/.well-known/oauth-protected-resource",
			"/.well-known/oauth-protected-resource/mcp",
		]) {
			const response = await SELF.fetch(`${BASE_URL}${path}`);
			expect(response.status, path).toBe(200);
			expect(response.headers.get("content-type")).toContain("application/json");
			const metadata = (await response.json()) as {
				resource?: string;
				authorization_servers?: string[];
				bearer_methods_supported?: string[];
			};
			expect(metadata.resource, path).toBe(MCP_URL);
			expect(metadata.authorization_servers, path).toContain(ISSUER);
			expect(metadata.bearer_methods_supported, path).toContain("header");
		}
	});

	it("keeps Dynamic Client Registration as a fallback alongside CIMD", async () => {
		const discovery = await SELF.fetch(
			`${BASE_URL}/.well-known/oauth-authorization-server/api/auth`,
		);
		expect(discovery.status).toBe(200);
		const metadata = (await discovery.json()) as {
			client_id_metadata_document_supported?: boolean;
			registration_endpoint?: string;
		};
		expect(metadata.client_id_metadata_document_supported).toBe(true);
		expect(metadata.registration_endpoint).toBe(`${ISSUER}/oauth2/register`);

		const registered = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json" },
			body: JSON.stringify({
				client_name: "Legacy MCP client",
				redirect_uris: ["https://legacy.example/callback"],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
				scope: "openid profile email offline_access",
			}),
		});
		expect(registered.status, await registered.clone().text()).toBe(201);
		const client = (await registered.json()) as { client_id?: string };
		expect(client.client_id).toBeTruthy();
	});

	it("publishes authorization-server and OpenID metadata with CIMD enabled", async () => {
		for (const path of [
			"/.well-known/oauth-authorization-server/api/auth",
			"/api/auth/.well-known/openid-configuration",
		]) {
			const response = await SELF.fetch(`${BASE_URL}${path}`);
			expect(response.status, path).toBe(200);
			const metadata = (await response.json()) as {
				issuer?: string;
				authorization_endpoint?: string;
				token_endpoint?: string;
				jwks_uri?: string;
				client_id_metadata_document_supported?: boolean;
				response_types_supported?: string[];
				code_challenge_methods_supported?: string[];
			};
			expect(metadata.issuer, path).toBe(ISSUER);
			expect(metadata.authorization_endpoint, path).toBe(
				`${ISSUER}/oauth2/authorize`,
			);
			expect(metadata.token_endpoint, path).toBe(`${ISSUER}/oauth2/token`);
			expect(metadata.jwks_uri, path).toBe(`${ISSUER}/jwks`);
			expect(metadata.client_id_metadata_document_supported, path).toBe(true);
			expect(metadata.response_types_supported, path).toContain("code");
			expect(metadata.code_challenge_methods_supported, path).toContain("S256");
		}

		const jwksResponse = await SELF.fetch(`${BASE_URL}/api/auth/jwks`);
		expect(jwksResponse.status).toBe(200);
		const jwks = (await jwksResponse.json()) as {
			keys?: Array<{ kid?: string; kty?: string; alg?: string }>;
		};
		expect(jwks.keys?.length).toBeGreaterThan(0);
		expect(jwks.keys?.[0]?.kid).toBeTruthy();
		expect(jwks.keys?.[0]?.kty).toBeTruthy();
	});
});

describe("security review", () => {
	it("does not grant wildcard CORS and rejects cross-origin cookie sign-out", async () => {
		const user = await signUp();

		// Discovery and API responses must never opt every website into reading
		// them. Browser cross-origin reads stay blocked unless explicitly allowed.
		const session = await user.browser.fetch("/api/auth/get-session", {
			headers: { origin: "https://evil.example" },
		});
		expect(session.status).toBe(200);
		expect(session.headers.get("access-control-allow-origin")).toBeNull();
		expect(session.headers.get("access-control-allow-credentials")).toBeNull();

		// A state-changing request with the session cookie from an untrusted origin
		// is rejected, so another site cannot sign the user out or change auth state.
		const signOut = await user.browser.fetch("/api/auth/sign-out", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: "https://evil.example",
			},
			body: "{}",
		});
		expect(signOut.status).toBe(403);
		const stillSignedIn = await user.browser.fetch("/api/auth/get-session");
		const current = (await stillSignedIn.json()) as { user?: { id: string } };
		expect(current.user?.id).toBe(user.userId);
	});
});

describe("protecting /mcp", () => {
	it("answers a missing bearer token with a 401 RFC 9728 discovery challenge", async () => {
		const response = await SELF.fetch(MCP_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/list",
				params: { _meta: MCP_META },
			}),
		});

		expect(response.status).toBe(401);
		const challenge = response.headers.get("www-authenticate") ?? "";
		expect(challenge.startsWith("Bearer ")).toBe(true);
		expect(challenge).toContain(
			`resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/mcp"`,
		);
		expect(
			response.headers.get("access-control-expose-headers")?.toLowerCase(),
		).toContain("www-authenticate");
		const body = (await response.json()) as JsonRpcResponse;
		expect(body.error?.code).toBe(-32000);
		expect(body.error?.message).toContain("missing authorization header");
	});

	it("answers an invalid or tampered bearer token with 401 invalid_token", async () => {
		const malformed = await SELF.fetch(MCP_URL, {
			method: "POST",
			headers: {
				authorization: "Bearer not-a-jwt",
				"content-type": "application/json",
				accept: "application/json",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/list",
				params: { _meta: MCP_META },
			}),
		});
		expect(malformed.status).toBe(401);
		const malformedChallenge = malformed.headers.get("www-authenticate") ?? "";
		expect(malformedChallenge).toContain('error="invalid_token"');
		expect(malformedChallenge).toContain(
			'resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp"',
		);
		expect(((await malformed.json()) as JsonRpcResponse).error?.code).toBe(-32000);

		// A real token with one signature byte changed must be rejected too.
		const setup = await createCaller();
		const [header, payload, signature] = setup.tokens.accessToken.split(".");
		expect(signature?.length).toBeGreaterThan(10);
		const flipped = (signature![0] === "A" ? "B" : "A") + signature!.slice(1);
		const tampered = await rpcWithToken(`${header}.${payload}.${flipped}`, "tools/list");
		expect(tampered.status).toBe(401);
		expect(tampered.headers.get("www-authenticate") ?? "").toContain(
			'error="invalid_token"',
		);
		expect(tampered.body.error).toBeTruthy();
	});
});

describe("sign-up, personal company and tokens", () => {
	it("creates a personal company on first sign-in and puts its id in the access token", async () => {
		const email = `adil-${crypto.randomUUID()}@example.com`;
		const user = await signUp(email, "Adil Khan");

		const organization = await env.AUTH_DB.prepare(
			"SELECT id, name, slug FROM organization WHERE slug = ?",
		)
			.bind(`personal-${user.userId.toLowerCase()}`)
			.first<{ id: string; name: string; slug: string }>();
		expect(organization).toBeTruthy();
		expect(organization?.name).toBe("Adil Khan's company");

		const memberships = await env.AUTH_DB.prepare(
			"SELECT organizationId, role FROM member WHERE userId = ?",
		)
			.bind(user.userId)
			.all<{ organizationId: string; role: string }>();
		expect(memberships.results).toEqual([
			{ organizationId: organization!.id, role: "admin" },
		]);

		const session = await env.AUTH_DB.prepare(
			"SELECT activeOrganizationId FROM session WHERE userId = ?",
		)
			.bind(user.userId)
			.first<{ activeOrganizationId: string | null }>();
		expect(session?.activeOrganizationId).toBe(organization!.id);

		const client = await createOAuthClient(user.browser);
		// A brand-new browser has no cookie yet: the authorize endpoint sends it
		// to /sign-in with the signed query, the helper posts the credentials
		// with oauth_query, then accepts consent.
		const freshBrowser = new Browser();
		const tokens = await authorizeAndExchange({
			client,
			user,
			browser: freshBrowser,
		});

		expect(tokens.claims.sub).toBe(user.userId);
		expect(tokens.claims.orgId).toBe(organization!.id);
		expect(tokens.claims.iss).toBe(ISSUER);
		expect(tokens.claims.aud).toContain(MCP_URL);
		expect(tokens.claims.client_id).toBe(client.clientId);
		// The role is never frozen into the token.
		expect(tokens.claims.role).toBeUndefined();
		expect(tokens.refreshToken).toBeTruthy();

		// Signing in again reuses the same personal company instead of making another.
		const secondSignIn = await new Browser().postJson("/api/auth/sign-in/email", {
			email,
			password: user.password,
		});
		expect(secondSignIn.status).toBe(200);
		const orgCount = await env.AUTH_DB.prepare(
			"SELECT COUNT(*) AS count FROM member WHERE userId = ?",
		)
			.bind(user.userId)
			.first<{ count: number }>();
		expect(orgCount?.count).toBe(1);
	});

	it("refreshes an access token and keeps the same user and company claims", async () => {
		const setup = await createCaller();
		expect(setup.tokens.refreshToken).toBeTruthy();

		const refreshed = await refreshAccessToken({
			client: setup.client,
			refreshToken: setup.tokens.refreshToken!,
		});

		expect(refreshed.accessToken).toBeTruthy();
		expect(refreshed.accessToken).not.toBe(setup.tokens.accessToken);
		expect(refreshed.claims.sub).toBe(setup.caller.userId);
		expect(refreshed.claims.orgId).toBe(setup.caller.orgId);
		expect(refreshed.refreshToken).toBeTruthy();

		const listed = await rpcWithToken(
			{ ...setup.caller, token: refreshed.accessToken },
			"tools/list",
		);
		expect(listed.status).toBe(200);
	});

	it("refuses to authorize a resource other than this server's /mcp URL", async () => {
		const setup = await createCaller();
		const pkce = await makePkce();
		const { url } = authorizationUrl({
			client: setup.client,
			pkce,
			resource: "https://other.example/mcp",
		});
		const response = await setup.browser.fetch(url.href, {
			headers: { accept: "text/html,application/xhtml+xml" },
		});
		expect([200, 302]).toContain(response.status);

		let callback: URL;
		if (response.status === 302) {
			callback = new URL(response.headers.get("location")!, BASE_URL);
		} else {
			const body = (await response.json()) as { url: string };
			callback = new URL(body.url, BASE_URL);
		}
		expect(`${callback.origin}${callback.pathname}`).toBe(
			setup.client.redirectUri,
		);
		expect(callback.searchParams.get("error")).toBe("invalid_target");
		expect(callback.searchParams.get("code")).toBeNull();
	});
});

describe("identity and company claims", () => {
	it("refuses a token that carries no company claim", async () => {
		const user = await signUp();
		// Clear the active company before authorization so the access-token
		// claims extension has no company to put in the token.
		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = NULL WHERE userId = ?",
		)
			.bind(user.userId)
			.run();

		const client = await createOAuthClient(user.browser);
		const tokens = await authorizeAndExchange({
			client,
			user,
			browser: user.browser,
		});
		expect(tokens.claims.sub).toBe(user.userId);
		expect(tokens.claims.orgId).toBeUndefined();

		const response = await rpcWithToken(tokens.accessToken, "tools/list");
		expect(response.status).toBe(403);
		expect(response.body.error?.code).toBe(-32000);
		expect(response.body.error?.message).toContain("does not name a company");
	});

	it("does not claim a company the session user is not a member of", async () => {
		const first = await createCaller();
		const second = await createCaller();
		// Point the first user's session at a company they do not belong to.
		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
		)
			.bind(second.caller.orgId, first.caller.userId)
			.run();

		const tokens = await authorizeAndExchange({
			client: first.client,
			user: first.user,
			browser: first.browser,
		});
		expect(tokens.claims.orgId).toBeUndefined();

		const response = await rpcWithToken(tokens.accessToken, "tools/list");
		expect(response.status).toBe(403);
		expect(response.body.error?.message).toContain("does not name a company");
	});

	it("refuses a valid token once the membership row has been removed", async () => {
		const setup = await createCaller();
		await env.AUTH_DB.prepare(
			"DELETE FROM member WHERE userId = ? AND organizationId = ?",
		)
			.bind(setup.caller.userId, setup.caller.orgId)
			.run();

		const response = await rpcWithToken(setup.caller, "tools/list");
		expect(response.status).toBe(403);
		expect(response.body.error?.code).toBe(-32000);
		expect(response.body.error?.message).toContain(
			"not a member of this company",
		);
	});

	it("looks the role up fresh from D1 on every call instead of trusting the token", async () => {
		const admin = await createCaller();
		const memberUser = await signUp();

		// Make memberUser a plain member of the admin's company, and point their
		// existing session at that company before authorizing.
		const memberRowId = crypto.randomUUID();
		await env.AUTH_DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
		)
			.bind(
				memberRowId,
				admin.caller.orgId,
				memberUser.userId,
				"member",
				new Date().toISOString(),
			)
			.run();
		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
		)
			.bind(admin.caller.orgId, memberUser.userId)
			.run();

		const memberClient = await createOAuthClient(memberUser.browser);
		const tokens = await authorizeAndExchange({
			client: memberClient,
			user: memberUser,
			browser: memberUser.browser,
		});
		expect(tokens.claims.orgId).toBe(admin.caller.orgId);
		expect(tokens.claims.role).toBeUndefined();
		const memberCaller = {
			token: tokens.accessToken,
			userId: memberUser.userId,
			orgId: admin.caller.orgId,
		};

		// Admin can list the company's two members.
		const adminResult = await callTool(
			admin.caller,
			"list_company_members",
			{},
		);
		expect(adminResult?.isError).toBeUndefined();
		expect(adminResult?.structuredContent?.members).toEqual(
			expect.arrayContaining([
				{ id: admin.caller.userId, role: "admin" },
				{ id: memberUser.userId, role: "member" },
			]),
		);
		expect(adminResult?.structuredContent?.count).toBe(2);

		// A member gets a clear 403-style tool error, even calling it directly.
		const denied = await callTool(memberCaller, "list_company_members", {});
		expect(denied?.isError).toBe(true);
		expect(denied?.content?.[0]?.text).toContain("403 Forbidden");
		expect(denied?.content?.[0]?.text).toContain("admins");
		expect(denied?.structuredContent).toBeUndefined();

		// Promote in D1 only; the already-issued token now passes because the
		// role is read from the membership table on each request.
		await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE id = ?")
			.bind(memberRowId)
			.run();
		const promoted = await callTool(
			memberCaller,
			"list_company_members",
			{},
		);
		expect(promoted?.isError).toBeUndefined();
		expect(promoted?.structuredContent?.members).toEqual(
			expect.arrayContaining([
				{ id: admin.caller.userId, role: "admin" },
				{ id: memberUser.userId, role: "admin" },
			]),
		);
		expect(promoted?.structuredContent?.count).toBe(2);
	});
});

describe("tenant isolation", () => {
	it("stores notes under org, user and note ids and hides them from other users", async () => {
		const alice = await createCaller();
		const bob = await createCaller();
		const company = "Karachi Foods";
		const note = await createNote(
			alice.caller,
			"Alice's private pricing note",
			company,
		);

		const aliceKey = `org:${alice.caller.orgId}:user:${alice.caller.userId}:note:${note.id}`;
		const stored = await env.NOTES.get<{ text: string }>(aliceKey, "json");
		expect(stored?.text).toBe("Alice's private pricing note");
		const prefix = `org:${alice.caller.orgId}:user:${alice.caller.userId}:note:`;
		const keys = await env.NOTES.list({ prefix });
		expect(keys.keys.map((key) => key.name)).toEqual([aliceKey]);

		// Bob cannot list, read, delete or attach Alice's note.
		const bobList = await callTool(bob.caller, "list_notes", { company });
		expect(bobList?.structuredContent?.count).toBe(0);
		expect(bobList?.structuredContent?.notes).toEqual([]);

		const bobRead = await callTool(bob.caller, "get_note", { id: note.id });
		expect(bobRead?.isError).toBe(true);
		expect(bobRead?.content?.[0]?.text).toContain("could not find");

		const bobDelete = await callTool(bob.caller, "delete_note", { id: note.id });
		expect(bobDelete?.isError).toBe(true);

		const bobResources = await rpcWithToken(bob.caller, "resources/list", {});
		expect(bobResources.status).toBe(200);
		expect(bobResources.body.result?.resources).toEqual([]);

		const bobResource = await rpcWithToken(bob.caller, "resources/read", {
			uri: `note://${note.id}`,
		});
		expect(bobResource.status).toBe(200);
		expect(bobResource.body.error?.code).toBe(-32602);

		// Alice's note is untouched and still visible only to Alice.
		const stillStored = await env.NOTES.get(aliceKey, "json");
		expect(stillStored).toBeTruthy();
		const aliceList = await callTool(alice.caller, "list_notes", { company });
		expect(aliceList?.structuredContent?.count).toBe(1);
		expect(
			(aliceList?.structuredContent?.notes as Array<{ id: string }>)[0]?.id,
		).toBe(note.id);
	});

	it("keeps each user's note in their own KV prefix even inside the same company", async () => {
		const admin = await createCaller();
		const teammate = await signUp();
		await env.AUTH_DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
		)
			.bind(
				crypto.randomUUID(),
				admin.caller.orgId,
				teammate.userId,
				"admin",
				new Date().toISOString(),
			)
			.run();
		await env.AUTH_DB.prepare(
			"UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
		)
			.bind(admin.caller.orgId, teammate.userId)
			.run();
		const teammateClient = await createOAuthClient(teammate.browser);
		const tokens = await authorizeAndExchange({
			client: teammateClient,
			user: teammate,
			browser: teammate.browser,
		});
		const teammateCaller = {
			token: tokens.accessToken,
			userId: teammate.userId,
			orgId: admin.caller.orgId,
		};

		const note = await createNote(admin.caller, "Admin only note", "Karachi Foods");
		expect(tokens.claims.orgId).toBe(admin.caller.orgId);
		expect(teammateCaller.userId).not.toBe(admin.caller.userId);

		const teammateList = await callTool(teammateCaller, "list_notes", {
			company: "Karachi Foods",
		});
		expect(teammateList?.structuredContent?.count).toBe(0);
		const teammateRead = await callTool(teammateCaller, "get_note", {
			id: note.id,
		});
		expect(teammateRead?.isError).toBe(true);

		const adminList = await callTool(admin.caller, "list_notes", {});
		expect(adminList?.structuredContent?.count).toBe(1);
	});
});

describe("sign-in and consent pages", () => {
	it("renders the signed-query sign-in page and rejects tampered or unsigned queries", async () => {
		const user = await signUp();
		const client = await createOAuthClient(user.browser);
		const { consentUrl } = await beginConsent({
			client,
			user,
			browser: user.browser,
		});
		const signedQuery = consentUrl.search.slice(1);

		const plain = await SELF.fetch(`${BASE_URL}/sign-in`, {
			headers: { accept: "text/html" },
		});
		expect(plain.status).toBe(200);
		const plainHtml = await plain.text();
		expect(plainHtml).toContain("Sign in or create your account");
		expect(plainHtml).not.toContain('data-oauth-query="');
		expect(plainHtml).toContain('name="email"');
		expect(plainHtml).toContain('name="password"');

		const signed = await SELF.fetch(`${BASE_URL}/sign-in?${signedQuery}`, {
			headers: { accept: "text/html" },
		});
		expect(signed.status).toBe(200);
		const signedHtml = await signed.text();
		expect(signedHtml).toContain("data-oauth-query=");
		expect(signedHtml).toContain("finish connecting your AI app");
		expect(signedHtml).toContain("&amp;"); // the signed query is attribute-escaped

		const tamperedQuery = signedQuery.replace(
			/client_id=[^&]+/,
			"client_id=attacker-chosen-client",
		);
		expect(tamperedQuery).not.toBe(signedQuery);
		const tampered = await SELF.fetch(`${BASE_URL}/sign-in?${tamperedQuery}`, {
			headers: { accept: "text/html" },
		});
		expect(tampered.status).toBe(400);
		expect(await tampered.text()).toContain("invalid or has expired");

		const forged = await SELF.fetch(`${BASE_URL}/sign-in?sig=forged&exp=1`, {
			headers: { accept: "text/html" },
		});
		expect(forged.status).toBe(400);
		expect(await forged.text()).toContain("invalid or has expired");

		const head = await SELF.fetch(`${BASE_URL}/sign-in`, {
			method: "HEAD",
			headers: { accept: "text/html" },
		});
		expect(head.status).toBe(200);
		expect(await head.text()).toBe("");

		const postSignIn = await SELF.fetch(`${BASE_URL}/sign-in`, {
			method: "POST",
		});
		expect(postSignIn.status).toBe(405);
		expect(postSignIn.headers.get("allow")).toBe("GET, HEAD");

		const postConsent = await SELF.fetch(`${BASE_URL}/consent`, {
			method: "POST",
		});
		expect(postConsent.status).toBe(405);
		expect(postConsent.headers.get("allow")).toBe("GET, HEAD");
	});

	it("shows the consent page, redirects signed-out visitors to sign-in, and records deny", async () => {
		const user = await signUp();
		const client = await createOAuthClient(user.browser, {
			client_name: `<img src=x onerror="alert(1)"> & "Evil"`,
		});
		const { consentUrl } = await beginConsent({
			client,
			user,
			browser: user.browser,
		});
		const signedQuery = consentUrl.search.slice(1);

		// Signed out: send the visitor back to sign-in with the same signed query.
		const signedOut = await SELF.fetch(`${BASE_URL}/consent?${signedQuery}`, {
			redirect: "manual",
			headers: { accept: "text/html" },
		});
		expect(signedOut.status).toBe(302);
		expect(signedOut.headers.get("location")).toBe(`/sign-in?${signedQuery}`);
		expect(signedOut.headers.get("cache-control")).toBe("no-store");

		// Signed in: the consent page escapes client-provided fields and locks
		// the page down with a strict CSP.
		const page = await user.browser.fetch(`/consent?${signedQuery}`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		expect(page.headers.get("content-security-policy")).toBe(
			"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
		);
		expect(page.headers.get("x-frame-options")).toBe("DENY");
		expect(page.headers.get("x-content-type-options")).toBe("nosniff");
		expect(page.headers.get("referrer-policy")).toBe("no-referrer");
		expect(page.headers.get("cache-control")).toBe("no-store");

		const html = await page.text();
		expect(html).toContain("Allow");
		expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
		expect(html).not.toContain("<img src=x");
		expect(html).not.toContain("javascript:alert");
		expect(html).toContain("client.example");
		expect(html).toContain("data-oauth-query=");

		const tamperedQuery = signedQuery.replace(
			/state=[^&]+/,
			"state=attacker-state",
		);
		const tampered = await user.browser.fetch(`/consent?${tamperedQuery}`);
		expect(tampered.status).toBe(400);
		expect(await tampered.text()).toContain("invalid or has expired");

		const unsigned = await user.browser.fetch(
			"/consent?client_id=attacker-chosen-client",
		);
		expect(unsigned.status).toBe(400);
		expect(await unsigned.text()).toContain("invalid or has expired");

		// Clicking Deny sends the browser back to the client with access_denied,
		// never an authorization code.
		const denied = await user.browser.postJson("/api/auth/oauth2/consent", {
			accept: false,
			oauth_query: signedQuery,
		});
		expect(denied.status).toBe(200);
		const deniedBody = (await denied.json()) as {
			redirect?: boolean;
			url?: string;
		};
		expect(deniedBody.redirect).toBe(true);
		const deniedUrl = new URL(deniedBody.url!, BASE_URL);
		expect(`${deniedUrl.origin}${deniedUrl.pathname}`).toBe(
			client.redirectUri,
		);
		expect(deniedUrl.searchParams.get("error")).toBe("access_denied");
		expect(deniedUrl.searchParams.get("state")).toBeTruthy();
		expect(deniedUrl.searchParams.get("code")).toBeNull();
	});

	it("escapes untrusted page input and formats client details safely", () => {
		expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
			"&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
		);
		expect(describeRedirectUri("https://client.example/callback?code=1")).toBe(
			"client.example",
		);
		expect(describeRedirectUri("myapp://callback")).toBe("myapp://callback");
		expect(describeRedirectUri("not a uri")).toBe("not a uri");
		expect(describeClientId("https://claude.ai/oauth/client.json")).toBe(
			"claude.ai",
		);
		expect(describeClientId("opaque-registered-client")).toBe(
			"opaque-registered-client",
		);
		expect(
			parseUserInfoClaimNames(
				JSON.stringify({ userinfo: { email: null, name: null } }),
			),
		).toEqual(["email", "name"]);
		expect(parseUserInfoClaimNames("not json")).toEqual([]);
		expect(parseUserInfoClaimNames(null)).toEqual([]);
		expect(
			parseUserInfoClaimNames(JSON.stringify({ userinfo: ["email"] })),
		).toEqual([]);

		const message = messagePage({
			title: "<t>",
			heading: "<h1>x</h1>",
			message: "a & b",
		});
		expect(message).toContain("&lt;h1&gt;x&lt;/h1&gt;");
		expect(message).toContain("a &amp; b");
		expect(message).not.toContain("<h1>x</h1>");

		const html = consentPage({
			oauthQuery: `state="><script>alert(1)</script>&x=1`,
			clientName: `<img src=x onerror=alert(1)>`,
			clientId: "https://claude.ai/oauth/client.json",
			clientUri: "javascript:alert(1)",
			redirectUri: "javascript:alert(1)",
			scopes: ["openid", "offline_access", "<script>"],
			userInfoClaims: ["email", "<b>name</b>"],
			email: "user@example.com<script>",
		});
		expect(html).not.toContain("<img");
		expect(html).not.toContain('href="javascript:');
		expect(html).not.toContain("<b>name</b>");
		expect(html).not.toContain("Website</dt>");
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
		expect(html).toContain("<code>claude.ai</code>");
		expect(html).toContain("&lt;script&gt;");
		expect(html).toContain(
			'data-oauth-query="state=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;x=1"',
		);
		// A safe https website is shown as a hardened host link, never as a logo.
		const withSite = consentPage({
			oauthQuery: "state=1",
			clientName: "Claude",
			clientId: "https://claude.ai/oauth/client.json",
			clientUri: "https://claude.ai/?ref=<x>",
			redirectUri: "https://claude.ai/api/mcp/auth_callback",
			scopes: ["openid"],
			userInfoClaims: [],
			email: "user@example.com",
		});
		expect(withSite).toContain(
			'<a href="https://claude.ai/?ref=%3Cx%3E" target="_blank" rel="noopener noreferrer nofollow">claude.ai</a>',
		);
		expect(withSite).toContain("<dd><code>claude.ai</code></dd>");
		expect(withSite).not.toContain("<img");
	});
});
