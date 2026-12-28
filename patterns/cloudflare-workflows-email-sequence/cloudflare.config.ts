import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workflows-email-sequence",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			DB: bindings.d1({ name: "onboarding" }),
			EMAIL_API_URL: bindings.text("https://example.com/send"),
			ONBOARDING: bindings.workflow({
				name: "onboarding",
				worker: "cloudflare-workflows-email-sequence",
				exportName: "Onboarding",
			}),
		},
		exports: {
			Onboarding: exports.workflow({ name: "onboarding" }),
		},
	},
});
