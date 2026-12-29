import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const codeSandbox = defineContainer({
	name: "code-sandbox",
	schedulingPolicy: "durable-object",
	images: {
		sandbox: {
			dockerfile: "./Dockerfile",
		},
	},
});

export default defineConfig({
	containers: [codeSandbox],
	worker: {
		name: "cloudflare-sandbox-code-runner",
		compatibilityDate: "2026-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		env: {
			SANDBOXES: bindings.durableObject({
				exportName: "CodeSandbox",
				worker: "cloudflare-sandbox-code-runner",
			}),
		},
		exports: {
			CodeSandbox: exports.durableObject({
				container: codeSandbox,
				storage: "sqlite",
			}),
		},
	},
});
