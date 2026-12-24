import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-08-auth",
				id: "4134e82a-b76d-4c99-a368-6db86372fb87",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "11bfe4f6d60a4526bfad7fee72805235",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "74967016814d4943b5d090496979c35c",
			}),
			CACHE: bindings.kv({
				id: "b7f7d7bd77864a6bbe3f9f6104fc043c",
			}),
			AI: bindings.ai(),
		},
	},
});
