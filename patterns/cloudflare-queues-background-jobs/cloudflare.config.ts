import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-queues-background-jobs",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			JOBS: bindings.queue({ name: "jobs" }),
			WEBHOOK_URL: bindings.text("https://example.com/webhook"),
		},
		triggers: [
			triggers.queue({
				deadLetterQueue: "jobs-dead-letters",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxConcurrency: 5,
				maxRetries: 5,
				name: "jobs",
			}),
		],
	},
});
