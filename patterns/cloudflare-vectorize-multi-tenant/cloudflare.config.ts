import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cloudflare-vectorize-multi-tenant",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			AI: bindings.ai(),
			VECTORS: bindings.vectorize({ name: "rag-docs" }),
		},
	},
});
