import { mergedSpec } from "./docs";
import { type Env, matchRoute } from "./routes";

function json(body: unknown, status: number, requestId: string): Response {
	return Response.json(body, { status, headers: { "x-request-id": requestId } });
}

async function proxy(request: Request, env: Env, pathname: string, requestId: string): Promise<Response> {
	const route = matchRoute(pathname);
	if (!route) return json({ error: "Not found", path: pathname }, 404, requestId);
	const service = env[route.service];
	if (!service) return json({ error: "Service unavailable", route: route.prefix }, 503, requestId);

	const headers = new Headers(request.headers);
	headers.set("x-request-id", requestId);

	if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
		return service.fetch(new Request(request, { headers }));
	}

	const canHaveBody = request.method !== "GET" && request.method !== "HEAD";
	const started = Date.now();
	const response = await service.fetch(
		new Request(request.url, {
			method: request.method,
			headers,
			body: canHaveBody ? request.body : null,
			redirect: "manual",
			...(canHaveBody && request.body ? { duplex: "half" } : {}),
		} as RequestInit),
	);
	console.log("proxied", { route: route.prefix, method: request.method, status: response.status, ms: Date.now() - started, requestId });

	const out = new Response(response.body, response);
	out.headers.set("x-request-id", requestId);
	return out;
}

export default {
	async fetch(request, env): Promise<Response> {
		const requestId = request.headers.get("x-request-id")?.slice(0, 100) || crypto.randomUUID();
		const { pathname } = new URL(request.url);
		try {
			if (pathname === "/health") return json({ status: "ok" }, 200, requestId);
			if (pathname === "/v1/doc" && request.method === "GET") return json(await mergedSpec(env), 200, requestId);
			if (pathname.startsWith("/v1/")) return await proxy(request, env, pathname, requestId);
			return json({ error: "Not found", path: pathname }, 404, requestId);
		} catch (error) {
			console.error("gateway error", { path: pathname, error: String(error), requestId });
			return json({ error: "Internal error", requestId }, 500, requestId);
		}
	},
} satisfies ExportedHandler<Env>;
