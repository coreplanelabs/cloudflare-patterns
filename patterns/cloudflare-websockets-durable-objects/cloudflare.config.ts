import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-websockets-durable-objects",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			ROOMS: bindings.durableObject({
				exportName: "Room",
				worker: "cloudflare-websockets-durable-objects",
			}),
		},
		exports: {
			Room: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
