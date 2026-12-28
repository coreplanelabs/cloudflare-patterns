import { cloudflare } from "@cloudflare/vite-plugin";
import { defineWorker } from "cf/config";
import { defineConfig } from "vite";

const services = ["users", "orders", "billing", "search"].map((service) => ({
	config: defineWorker({
		name: `cloudflare-workers-api-gateway-${service}`,
		compatibilityDate: "2026-12-01",
		entrypoint: `src/${service}.ts`,
		previewUrls: false,
		workersDev: false,
	}),
}));

export default defineConfig({
	plugins: [
		cloudflare({
			auxiliaryWorkers: services,
		}),
	],
});
