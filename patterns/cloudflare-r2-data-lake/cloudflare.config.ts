import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-r2-data-lake",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			ACCOUNT_ID: bindings.text("your-account-id"),
			EVENTS: bindings.pipeline({ streamId: "your-stream-id" }),
			LAKE_BUCKET: bindings.text("events-lake"),
			LAKE_TABLE: bindings.text("lake.events"),
			MAX_LAG_MINUTES: bindings.text("10"),
		},
		triggers: [
			triggers.scheduled({ schedule: "*/5 * * * *" }),
		],
	},
});
