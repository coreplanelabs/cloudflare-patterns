import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workers-rate-limiting",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			LIMITERS: bindings.durableObject({
				worker: "cloudflare-workers-rate-limiting",
				exportName: "TokenBucket",
			}),
			ORIGIN_URL: bindings.text("https://example.com"),
		},
		exports: {
			TokenBucket: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
