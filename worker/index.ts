import { EventBatch, type EventsSink, placeOf } from "./events";
import { handleMcp, type McpPattern } from "./mcp";

interface Assets {
	fetch(request: Request): Promise<Response>;
}

interface WaitUntil {
	waitUntil(promise: Promise<unknown>): void;
}

interface Env {
	ASSETS: Assets;
	POLYLANE_EVENTS?: EventsSink;
}

const CORS: Record<string, string> = {
	"access-control-allow-origin": "*",
	"access-control-allow-methods": "POST, OPTIONS",
	"access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id",
	"x-content-type-options": "nosniff",
};

const CANONICAL_HOST = "cloudflarepatterns.com";
const REDIRECT_HOSTS = new Set(["cfpatterns.com", "www.cfpatterns.com", "cloudflarepatterns.dev", "www.cloudflarepatterns.dev", "www.cloudflarepatterns.com"]);

export function canonicalRedirect(request: Request): Response | null {
	const url = new URL(request.url);
	if (!REDIRECT_HOSTS.has(url.hostname)) return null;
	url.protocol = "https:";
	url.hostname = CANONICAL_HOST;
	url.port = "";
	const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
	return Response.redirect(url.toString(), status);
}

let cached: Promise<McpPattern[]> | undefined;

function loadPatterns(env: Env, origin: string): Promise<McpPattern[]> {
	cached ??= env.ASSETS.fetch(new Request(new URL("/api/patterns.json", origin)))
		.then(async (response) => {
			if (!response.ok) throw new Error(`The pattern index answered ${response.status}`);
			return ((await response.json()) as { patterns: McpPattern[] }).patterns;
		})
		.catch((error: unknown) => {
			cached = undefined;
			throw error;
		});
	return cached;
}

export default {
	async fetch(request: Request, env: Env, ctx: WaitUntil): Promise<Response> {
		const redirect = canonicalRedirect(request);
		if (redirect) return redirect;
		const url = new URL(request.url);
		if (url.pathname === "/mcp") {
			if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
			const batch = new EventBatch(placeOf(request));
			const response = await handleMcp(request, () => loadPatterns(env, url.origin), (type, data) => batch.add(type, data));
			ctx.waitUntil(batch.send(env.POLYLANE_EVENTS));
			for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
			return response;
		}
		return env.ASSETS.fetch(request);
	},
};
