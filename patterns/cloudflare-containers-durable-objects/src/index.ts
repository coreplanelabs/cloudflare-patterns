import { DurableObject } from "cloudflare:workers";
import { ContainerHost } from "./container-host";

interface Env {
	CONTAINERS: DurableObjectNamespace<AppContainer>;
}

const ROUTE = /^\/([A-Za-z0-9_-]{1,64})(\/.*)?$/;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

export class AppContainer extends DurableObject<Env> {
	private readonly host: ContainerHost;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const container = ctx.container;
		const image = container?.images.app;
		if (!container || !image) throw new Error("The AppContainer container is not configured");
		this.host = new ContainerHost(container, {
			image,
			instance: "basic",
			env: { PORT: "8080", INSTANCE: ctx.id.toString() },
			port: 8080,
			inactivityTimeoutMs: 10 * 60 * 1000,
		});
		ctx.blockConcurrencyWhile(() => this.host.resume());
	}

	async fetch(request: Request): Promise<Response> {
		return this.host.fetch(request);
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		const match = ROUTE.exec(url.pathname);
		if (!match) return Response.json({ error: "Use /<name>/<path>." }, { status: 404 });

		const hasBody = request.method !== "GET" && request.method !== "HEAD";
		const body = hasBody ? await request.arrayBuffer() : undefined;
		if (body && body.byteLength > MAX_BODY_BYTES) return Response.json({ error: "Body too large." }, { status: 413 });

		const forwarded = new Request(new URL(`${match[2] ?? "/"}${url.search}`, url.origin), {
			method: request.method,
			headers: request.headers,
			body,
		});
		try {
			return await env.CONTAINERS.getByName(match[1] as string).fetch(forwarded);
		} catch (error) {
			console.error("container request failed", { name: match[1], error: String(error) });
			return Response.json({ error: "The container is not available." }, { status: 502 });
		}
	},
} satisfies ExportedHandler<Env>;
