import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-workers-api-gateway",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			BILLING: bindings.worker({
				worker: "cloudflare-workers-api-gateway-billing",
			}),
			ORDERS: bindings.worker({
				worker: "cloudflare-workers-api-gateway-orders",
			}),
			SEARCH: bindings.worker({
				worker: "cloudflare-workers-api-gateway-search",
			}),
			USERS: bindings.worker({
				worker: "cloudflare-workers-api-gateway-users",
			}),
		},
	},
});
