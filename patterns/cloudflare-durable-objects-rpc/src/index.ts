export { Ledger, LedgerService } from "./ledger";

export default {
	async fetch(): Promise<Response> {
		return Response.json({ error: "This Worker hosts the Ledger Durable Object. Call it over RPC." }, { status: 404 });
	},
} satisfies ExportedHandler;
