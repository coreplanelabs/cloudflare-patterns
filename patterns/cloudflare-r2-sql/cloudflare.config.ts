import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-r2-sql",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			ACCOUNT_ID: bindings.text("your-account-id"),
			LAKE_BUCKET: bindings.text("events-lake"),
			LAKE_TABLE: bindings.text("analytics.events"),
		},
	},
});
