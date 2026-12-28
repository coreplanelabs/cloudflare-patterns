import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./index.ts" with { type: "cf-worker" };

export default defineConfig({
	accountId: "d13d7a6ff47871bbd2d66e088ea38a21",
	worker: {
		name: "cloudflare-patterns-site",
		compatibilityDate: "2026-12-01",
		entrypoint,
		domains: [
			"cloudflarepatterns.com",
			"cloudflarepatterns.dev",
			"cfpatterns.com",
			"www.cloudflarepatterns.com",
			"www.cloudflarepatterns.dev",
			"www.cfpatterns.com",
		],
		assets: {
			htmlHandling: "drop-trailing-slash",
			notFoundHandling: "404-page",
			runWorkerFirst: true,
		},
		env: {
			ASSETS: bindings.assets(),
			POLYLANE_EVENTS: bindings.worker({
				exportName: "CloudflarePatternsEvents",
				worker: "nominal-api-cli-telemetry-prod",
			}),
		},
		workersDev: false,
	},
});
