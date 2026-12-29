import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings, defineWorker } from "cf/config";
import { defineConfig } from "vite";

const HOST = "cloudflare-durable-objects-rpc";

const consumer = defineWorker({
	name: "cloudflare-durable-objects-rpc-consumer",
	compatibilityDate: "2026-12-01",
	entrypoint: "src/consumer.ts",
	env: {
		LEDGER: bindings.worker({
			exportName: "LedgerService",
			worker: HOST,
		}),
		LEDGERS: bindings.durableObject({
			exportName: "Ledger",
			worker: HOST,
		}),
	},
});

export default defineConfig({
	plugins: [
		cloudflare({
			auxiliaryWorkers: [
				{
					config: consumer,
				},
			],
		}),
	],
});
