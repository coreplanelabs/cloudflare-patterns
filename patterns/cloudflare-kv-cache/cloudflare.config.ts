import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-kv-cache",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			CACHE: bindings.kv(),
			DB: bindings.d1({ name: "products" }),
		},
	},
});
