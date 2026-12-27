import type { APIRoute } from "astro";
import { getPatterns } from "../lib/patterns";
import { MCP_URL, REPO_URL, SITE_URL } from "../lib/site";

export const GET: APIRoute = async () => {
	const patterns = await getPatterns();
	const lines = [
		"# Cloudflare Patterns",
		"",
		"> Open-source architecture patterns for the Cloudflare Developer Platform. Each pattern has a diagram, a README and a Worker that deploys as is.",
		"",
		"## MCP server",
		"",
		`- ${MCP_URL}: Streamable HTTP, no authentication. Tools: search_patterns, get_pattern, list_services. Prompt: build_on_cloudflare.`,
		"",
		"## Patterns",
		"",
		...patterns.map(({ entry }) => `- [${entry.data.title}](${SITE_URL}/patterns/${entry.id}): ${entry.data.description}`),
		"",
		"## Data",
		"",
		`- [Every pattern as JSON](${SITE_URL}/api/patterns.json): README, diagram and source files of each pattern`,
		`- [Source on GitHub](${REPO_URL})`,
		"",
	];
	return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
};
