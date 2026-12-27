import { MCP_NAME } from "./site";

export interface CodingAgent {
	id: string;
	name: string;
	logo: string;
	lightLogo?: string;
	file: string;
	snippet: (url: string) => string;
}

export const CODING_AGENTS: CodingAgent[] = [
	{ id: "claude-code", name: "Claude Code", logo: "/agents/claude.svg", file: "Terminal", snippet: (url) => `claude mcp add --transport http ${MCP_NAME} ${url}` },
	{ id: "codex", name: "Codex", logo: "/agents/codex.svg", file: "~/.codex/config.toml", snippet: (url) => `[mcp_servers.${MCP_NAME}]\nurl = "${url}"` },
	{
		id: "cursor",
		name: "Cursor",
		logo: "/agents/cursor.svg",
		lightLogo: "/agents/cursor-light.svg",
		file: ".cursor/mcp.json",
		snippet: (url) => JSON.stringify({ mcpServers: { [MCP_NAME]: { url } } }, null, 2),
	},
	{
		id: "opencode",
		name: "OpenCode",
		logo: "/agents/opencode.svg",
		lightLogo: "/agents/opencode-light.svg",
		file: "opencode.json",
		snippet: (url) => JSON.stringify({ mcp: { [MCP_NAME]: { type: "remote", url } } }, null, 2),
	},
	{
		id: "copilot",
		name: "Copilot",
		logo: "/agents/copilot.svg",
		lightLogo: "/agents/copilot-light.svg",
		file: ".vscode/mcp.json",
		snippet: (url) => JSON.stringify({ servers: { [MCP_NAME]: { type: "http", url } } }, null, 2),
	},
];

export function agentPrompt(url: string): string {
	return `Add a remote MCP server named "${MCP_NAME}" at ${url}. Use Streamable HTTP without credentials.

1. Connect to the server and confirm that it offers search_patterns and get_pattern.
2. Before you build something on Cloudflare, call search_patterns for what it has to do and get_pattern for each pattern that fits.
3. Start from the pattern's code and keep its retries, limits and error handling. Cite the pattern's url.`;
}

export function patternPrompt(pattern: { slug: string; title: string; url: string; mcpUrl: string }): string {
	return `Build this into the project with the Cloudflare pattern "${pattern.title}": ${pattern.url}

1. Read the whole pattern first. Call get_pattern with the slug "${pattern.slug}" on the ${MCP_NAME} MCP server (${pattern.mcpUrl}, Streamable HTTP, no credentials). If you can't connect, read ${pattern.url} instead.
2. Start from the pattern's code and wrangler config. Adapt the names and bindings to this project, and keep its retries, limits and error handling.
3. Go through "How it breaks in production" and tell me which failures apply here and how the code handles each one.`;
}
