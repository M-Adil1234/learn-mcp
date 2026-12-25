import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-10",
		compatibilityDate: "2026-12-25",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-10-auth",
				id: "5046c566-685e-483a-858e-31fa815d7dbd",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "d1d6e2fcf7dc4990b5df9d46f1df8fc2",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "63818b150c8046c8b736b12661462e90",
			}),
			CACHE: bindings.kv({
				id: "f35c3183353e475fbf1d1b783b7054b9",
			}),
			AI: bindings.ai(),
		},
	},
});
