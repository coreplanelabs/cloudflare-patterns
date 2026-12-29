import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workers-code-mode",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			ALLOW_WRITES: bindings.text("false"),
			API_BASE_URL: bindings.text("https://api.weather.gov"),
			LOADER: bindings.workerLoader(),
			SPEC_URL: bindings.text("https://api.weather.gov/openapi.json"),
			USER_AGENT: bindings.text("cloudflare-workers-code-mode (you@example.com)"),
		},
	},
});
