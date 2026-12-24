import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import { fetchClientMetadataResource } from "./oauth-network";

/**
 * Public origin of this step's Worker. The deployed Worker uses the default;
 * `BETTER_AUTH_URL=http://localhost:8787` in `.dev.vars` lets `npm run dev`
 * run the same OAuth flow locally.
 */
const DEFAULT_BASE_URL = "https://learn-mcp-step-08.adil-mcp.workers.dev";
export const BASE_URL = (process.env.BETTER_AUTH_URL || DEFAULT_BASE_URL).replace(
	/\/+$/,
	"",
);
/** The MCP endpoint; it is also the OAuth resource/audience for access tokens. */
export const RESOURCE_URI = `${BASE_URL}/mcp`;

function readSecret(): string {
	const secret = process.env.BETTER_AUTH_SECRET;
	if (!secret || secret.length < 32) {
		throw new Error(
			"BETTER_AUTH_SECRET is missing or shorter than 32 characters. Set a long random value in step-08-semantic-search-pgvector/.dev.vars for local development and with `wrangler secret put BETTER_AUTH_SECRET` for the deployed Worker (see .dev.vars.example).",
		);
	}
	return secret;
}

/**
 * Access tokens carry a snapshot of the caller's company (`orgId`). The role
 * is intentionally NOT put in the token: it is looked up from the membership
 * table on every request, so a demotion or removal applies immediately.
 */
async function companyClaimForSession(
	{ ctx, sessionId, user }: OAuthClaimExtensionInput,
): Promise<Record<string, unknown>> {
	if (!sessionId || !user) return {};

	// The session records the company the user chose when they connected.
	const session = await ctx.context.adapter.findOne<{
		activeOrganizationId?: string | null;
	}>({
		model: "session",
		where: [{ field: "id", value: sessionId }],
	});
	const orgId = session?.activeOrganizationId;
	if (!orgId) return {};

	// Only claim a company the user still belongs to.
	const membership = await ctx.context.adapter.findOne<{ id: string }>({
		model: "member",
		where: [
			{ field: "organizationId", value: orgId },
			{ field: "userId", value: user.id },
		],
	});
	return membership ? { orgId } : {};
}

/**
 * Better Auth configuration for the OAuth-protected MCP server.
 *
 * - `database: env.AUTH_DB` stores users, sessions, OAuth clients/tokens and
 *   companies/roles in the D1 database (business data lives in Neon Postgres).
 * - `jwt()` supplies the signing keys and JWKS the OAuth provider uses for
 *   JWT access tokens. `disabledPaths: ["/token"]` turns off the plugin's own
 *   session-to-JWT endpoint, so the OAuth provider is the only token issuer.
 * - `mcp()` is the OAuth 2.1 provider *and* the MCP protected-resource
 *   metadata endpoint. Do not add `oauthProvider()` as well.
 * - `cimd()` lets clients identify themselves with a Client ID Metadata
 *   Document URL (the 2026-07-28 profile), fetched by our Worker transport.
 * - `organization()` adds companies, memberships and roles. `creatorRole:
 *   "admin"` makes the creator of a company its admin (roles: admin/member).
 *   Invitations require the recipient's email to be verified before they can
 *   accept one; this server sends no email, so an operator must verify the
 *   address (or a production deployment must add an email provider).
 * - `databaseHooks.session.create.before` creates a personal company on a
 *   user's first sign-in and makes it the session's active company.
 */
/**
 * Organization plugin options, shared with the company tools so the server's
 * in-process adapter calls use exactly the deployed settings.
 */
export const ORGANIZATION_OPTIONS = {
	creatorRole: "admin" as const,
	requireEmailVerificationOnInvitation: true,
};

export const auth = betterAuth({
	appName: "learn-mcp-step-08",
	database: env.AUTH_DB,
	baseURL: BASE_URL,
	secret: readSecret(),
	emailAndPassword: { enabled: true },
	disabledPaths: ["/token"],
	plugins: [
		jwt({ disableSettingJwtHeader: true }),
		mcp({
			loginPage: "/sign-in",
			consentPage: "/consent",
			resource: RESOURCE_URI,
			// CIMD is preferred (2026-07-28 profile). Keep RFC 7591 Dynamic
			// Client Registration as the fallback older MCP clients still use.
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			extensions: [
				{
					claims: {
						accessToken: (input) => companyClaimForSession(input),
					},
				},
			],
		}),
		cimd({
			fetchClientMetadataResource,
			metadataProfile: "mcp-2026-07-28",
		}),
		organization(ORGANIZATION_OPTIONS),
	],
	databaseHooks: {
		session: {
			create: {
				// Runs when any new session is created (sign-up, sign-in, ...).
				// A user's first session gets a personal company; later sessions
				// default to their first company so tokens always carry an orgId.
				//
				// The organization plugin's `createOrganization` endpoint cannot
				// be called from here because `auth` is still being created. The
				// two rows it writes are simple, so they are written directly.
				before: async (session, ctx) => {
					if (session.activeOrganizationId) return;
					const adapter = ctx?.context.adapter;
					if (!adapter) return;

					const existing = await adapter.findOne<{ organizationId: string }>({
						model: "member",
						where: [{ field: "userId", value: session.userId }],
					});
					if (existing) {
						return {
							data: { activeOrganizationId: existing.organizationId },
						};
					}

					const user = await adapter.findOne<{
						name?: string | null;
						email?: string | null;
					}>({
						model: "user",
						where: [{ field: "id", value: session.userId }],
					});
					const label = (user?.name || user?.email || "User").trim() || "User";

					try {
						// Let Better Auth generate the ids. `adapter.create` ignores
						// a caller-supplied id unless forceAllowId is set.
						const organization = await adapter.create<{ id: string }>({
							model: "organization",
							data: {
								name: `${label}'s company`,
								slug: `personal-${session.userId.toLowerCase()}`,
								createdAt: new Date(),
							},
						});
						await adapter.create({
							model: "member",
							data: {
								organizationId: organization.id,
								userId: session.userId,
								// The creator is the company's admin (organization
								// plugin's `creatorRole: "admin"`).
								role: "admin",
								createdAt: new Date(),
							},
						});
						return { data: { activeOrganizationId: organization.id } };
					} catch (error) {
						// Another concurrent first sign-in may have created the
						// personal company first. Use that membership instead.
						const membership = await adapter.findOne<{ organizationId: string }>({
							model: "member",
							where: [{ field: "userId", value: session.userId }],
						});
						if (membership) {
							return {
								data: { activeOrganizationId: membership.organizationId },
							};
						}
						throw error;
					}
				},
			},
		},
	},
});
