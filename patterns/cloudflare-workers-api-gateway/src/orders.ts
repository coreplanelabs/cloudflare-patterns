import { WorkerEntrypoint } from "cloudflare:workers";

const MAX_BODY_BYTES = 64 * 1024;

const SPEC = {
	paths: {
		"/v1/orders": {
			post: { operationId: "createOrder", summary: "Create an order", responses: { "201": { description: "The order" } } },
		},
		"/v1/orders/live": { get: { operationId: "liveOrders", summary: "WebSocket of new orders", responses: { "101": { description: "Switching protocols" } } } },
		"/v1/refunds": { get: { operationId: "listRefunds", summary: "List refunds", responses: { "200": { description: "The refunds" } } } },
	},
};

export default class Orders extends WorkerEntrypoint {
	async fetch(request: Request): Promise<Response> {
		const requestId = request.headers.get("x-request-id") ?? "";
		const { pathname } = new URL(request.url);

		if (pathname === "/v1/orders/live") {
			if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket upgrade", { status: 426 });
			const [client, server] = Object.values(new WebSocketPair());
			server.accept();
			server.addEventListener("message", (event) => server.send(JSON.stringify({ type: "order.created", item: String(event.data), requestId })));
			return new Response(null, { status: 101, webSocket: client });
		}

		if (pathname === "/v1/orders" && request.method === "POST") {
			const text = await request.text();
			if (text.length > MAX_BODY_BYTES) return Response.json({ error: "Body too large" }, { status: 413 });
			let item: unknown;
			try {
				item = JSON.parse(text);
			} catch {
				return Response.json({ error: "Send a JSON body" }, { status: 400 });
			}
			return Response.json({ order: { id: `ord_${crypto.randomUUID().slice(0, 8)}`, item }, requestId }, { status: 201 });
		}

		if (pathname === "/v1/refunds" && request.method === "GET") return Response.json({ refunds: [], requestId });

		return Response.json({ error: "Not found", path: pathname }, { status: 404 });
	}

	async getOpenAPISpec() {
		return SPEC;
	}
}
