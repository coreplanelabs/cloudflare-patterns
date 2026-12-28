import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-for-saas-custom-domains",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			APP_HOST: bindings.text("app.example.com"),
			CNAME_TARGET: bindings.text("customers.example.com"),
			DB: bindings.d1({ name: "tenants" }),
			SAAS_ZONE_ID: bindings.text("your-zone-id"),
		},
	},
});
