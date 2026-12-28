import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workers-ai-clairic",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			AI_GATEWAY_ID: bindings.text("default"),
			AI: bindings.ai(),
			DB: bindings.d1({ name: "metric-forecasts" }),
		},
		triggers: [
			triggers.scheduled({ schedule: "5 * * * *" }),
		],
	},
});
