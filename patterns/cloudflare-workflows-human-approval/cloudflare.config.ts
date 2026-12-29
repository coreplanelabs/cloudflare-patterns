import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workflows-human-approval",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			APPLY_URL: bindings.text("https://example.com/apply"),
			APPROVALS: bindings.workflow({
				exportName: "Approval",
				name: "approvals",
				worker: "cloudflare-workflows-human-approval",
			}),
			NOTIFY_URL: bindings.text("https://example.com/notify"),
			PUBLIC_URL: bindings.text("https://example.com"),
		},
		exports: {
			Approval: exports.workflow({ name: "approvals" }),
		},
	},
});
