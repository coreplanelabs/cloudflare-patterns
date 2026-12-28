import { WorkerEntrypoint } from "cloudflare:workers";

const DOCUMENTS = [
	{ id: "usr_1", type: "user", text: "Ada Lovelace" },
	{ id: "usr_2", type: "user", text: "Grace Hopper" },
	{ id: "inv_1", type: "invoice", text: "Invoice inv_1, 49.00 USD, paid" },
];

const SPEC = {
	paths: {
		"/v1/search": {
			get: {
				operationId: "search",
				summary: "Search users and invoices",
				parameters: [{ name: "q", in: "query", required: true, schema: { type: "string", maxLength: 100 } }],
				responses: { "200": { description: "The matches" } },
			},
		},
	},
};

export default class Search extends WorkerEntrypoint {
	async fetch(request: Request): Promise<Response> {
		const requestId = request.headers.get("x-request-id") ?? "";
		const url = new URL(request.url);
		if (url.pathname !== "/v1/search" || request.method !== "GET") return Response.json({ error: "Not found", path: url.pathname }, { status: 404 });
		const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
		if (!q) return Response.json({ error: "Add a query: ?q=ada" }, { status: 400 });
		return Response.json({ results: DOCUMENTS.filter((doc) => doc.text.toLowerCase().includes(q)), requestId });
	}

	async getOpenAPISpec() {
		return SPEC;
	}
}
