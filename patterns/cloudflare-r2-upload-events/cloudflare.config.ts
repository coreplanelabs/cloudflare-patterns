import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-r2-upload-events",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			DB: bindings.d1({ name: "uploads-index" }),
			UPLOADS: bindings.r2({ name: "uploads" }),
		},
		triggers: [
			triggers.queue({
				deadLetterQueue: "upload-events-dead-letters",
				maxBatchSize: 25,
				maxRetries: 5,
				name: "upload-events",
			}),
		],
	},
});
