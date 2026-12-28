import { WorkerEntrypoint } from "cloudflare:workers";

const SPEC = {
	paths: {
		"/v1/billing/invoices": { get: { operationId: "listInvoices", summary: "List invoices", responses: { "200": { description: "The invoices" } } } },
	},
};

export default class Billing extends WorkerEntrypoint {
	async fetch(request: Request): Promise<Response> {
		const requestId = request.headers.get("x-request-id") ?? "";
		const { pathname } = new URL(request.url);
		if (pathname === "/v1/billing/invoices" && request.method === "GET") {
			return Response.json({ invoices: [{ id: "inv_1", amount: 4900, currency: "usd", status: "paid" }], requestId });
		}
		return Response.json({ error: "Not found", path: pathname }, { status: 404 });
	}

	async getOpenAPISpec() {
		return SPEC;
	}
}
