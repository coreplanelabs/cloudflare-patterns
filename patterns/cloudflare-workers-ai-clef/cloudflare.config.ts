import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workers-ai-clef",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			AI_GATEWAY_ID: bindings.text("default"),
			AI: bindings.ai(),
			CLEF_TIMEOUT_MS: bindings.text("5000"),
		},
	},
});
