import { handleMcp } from "./mcp";
import type { Env } from "./sandbox";

const CORS: Record<string, string> = {
	"access-control-allow-origin": "*",
	"access-control-allow-methods": "POST, OPTIONS",
	"access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version, mcp-session-id",
	"access-control-max-age": "86400",
};

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/mcp") return new Response("Not found. The MCP server is at /mcp.", { status: 404 });
		if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
		const response = await handleMcp(request, env);
		for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
		return response;
	},
} satisfies ExportedHandler<Env>;
