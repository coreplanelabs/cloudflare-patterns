import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-durable-objects-rpc",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			LEDGERS: bindings.durableObject({
				worker: "cloudflare-durable-objects-rpc",
				exportName: "Ledger",
			}),
		},
		exports: {
			Ledger: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
