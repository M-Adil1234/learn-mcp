import { validateClientIdUrl } from "@better-auth/cimd";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * HTTP statuses that redirect a request somewhere else. The CIMD transport
 * never follows them and never hands them to the plugin: a Client ID Metadata
 * Document must be served directly from the client_id URL over HTTPS.
 */
export const CIMD_REDIRECT_STATUSES: ReadonlySet<number> = new Set([
	301, 302, 303, 307, 308,
]);

function refusedRedirect(status: number): TypeError {
	return new TypeError(`CIMD metadata fetch refused redirect (HTTP ${status})`);
}

/**
 * Build a Client ID Metadata Document fetcher for Cloudflare Workers.
 *
 * Better Auth's Node transport (`@better-auth/cimd/node`) uses `node:https`
 * and `node:dns`, which Workers do not have. This transport uses the platform
 * `fetch` instead and keeps the same contract:
 *
 * - HTTPS only, GET or HEAD only, and only public-routable hosts.
 * - Honors the abort signal before and during the request.
 * - Uses `redirect: "manual"` and refuses every redirect status
 *   (301, 302, 303, 307, 308) instead of following it.
 * - Passes `304 Not Modified` through so the CIMD plugin can revalidate a
 *   cached document that it fetched with `If-None-Match` / `If-Modified-Since`.
 * - Passes other responses through unchanged; the CIMD plugin accepts only
 *   `200` application/json documents within its size limit.
 *
 * The optional `fetchImpl` lets tests exercise every response status without
 * touching the network.
 */
export function createCimdTransport(
	fetchImpl: typeof fetch = fetch,
): ClientMetadataResourceFetch {
	return async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);

		if (url.protocol !== "https:") {
			throw new TypeError("CIMD Worker transport requires an HTTPS URL");
		}
		if (request.method !== "GET" && request.method !== "HEAD") {
			throw new TypeError("CIMD Worker transport supports only GET and HEAD");
		}
		const urlProblem = validateClientIdUrl(url.href);
		if (urlProblem) {
			throw new TypeError(urlProblem);
		}

		request.signal.throwIfAborted();

		const response = await fetchImpl(request, { redirect: "manual" });

		// Platform fetch normally reports redirects as their real 3xx status
		// with `redirect: "manual"`. These guards cover a fetch implementation
		// that followed the redirect anyway or returned an opaque redirect.
		if (response.redirected) {
			throw new TypeError("CIMD metadata fetch followed a redirect");
		}
		if (
			(response.type as string) === "opaqueredirect" ||
			response.status === 0 ||
			CIMD_REDIRECT_STATUSES.has(response.status)
		) {
			await response.body?.cancel().catch(() => {});
			throw refusedRedirect(response.status);
		}

		// 304 has no body and keeps its validators (ETag, Cache-Control, ...);
		// hand it straight to the plugin so its cached document can be reused.
		return response;
	};
}

/** Transport used by the deployed Worker's `cimd()` plugin. */
export const fetchClientMetadataResource: ClientMetadataResourceFetch =
	createCimdTransport();
