import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const appContainer = defineContainer({
	name: "app-container",
	schedulingPolicy: "durable-object",
	images: {
		app: { dockerfile: "./container/Dockerfile" },
	},
});

export default defineConfig({
	worker: {
		name: "cloudflare-containers-durable-objects",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			CONTAINERS: bindings.durableObject({
				exportName: "AppContainer",
				worker: "cloudflare-containers-durable-objects",
			}),
		},
		exports: {
			AppContainer: exports.durableObject({
				container: appContainer,
				storage: "sqlite",
			}),
		},
	},
	containers: [appContainer],
});
