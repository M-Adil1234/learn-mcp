import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-09",
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-09-auth",
				id: "fc04f07b-91f0-460b-929b-e139c5c443d3",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "cedebe6f722c4f0da224dcd62efa18bb",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "b2c07ef3e2aa41a2b93d05d0ae805bf9",
			}),
			CACHE: bindings.kv({
				id: "55f78f03556a43e294d0682b94908cb4",
			}),
			AI: bindings.ai(),
		},
	},
});
