import { describe, expect, test } from "bun:test";
import { handleMcp, type McpPattern } from "./mcp";

function pattern(slug: string, title: string, services: string[], tags: string[], readme = ""): McpPattern {
	return {
		slug,
		title,
		description: `${title}, described.`,
		services,
		tags,
		authors: [{ name: "Ada", github: "ada" }],
		added: "2026-12-26",
		url: `https://cloudflarepatterns.com/patterns/${slug}`,
		sourceUrl: `https://github.com/coreplanelabs/cloudflare-patterns/tree/main/patterns/${slug}`,
		deployUrl: "https://deploy.workers.cloudflare.com/",
		degit: `npx degit coreplanelabs/cloudflare-patterns/patterns/${slug} ${slug}`,
		diagram: { nodes: [], edges: [] },
		readme,
		files: [{ path: "src/index.ts", language: "ts", code: "export default {};" }],
	};
}

const PATTERNS = [
	pattern("cloudflare-workers-rate-limiting", "Rate limiting Cloudflare Workers with a Durable Object token bucket", ["Cloudflare Workers", "Cloudflare Durable Objects"], ["rate-limiting"]),
	pattern("cloudflare-queues-background-jobs", "Background jobs with Cloudflare Queues and a dead letter queue", ["Cloudflare Workers", "Cloudflare Queues"], ["background-jobs"], "Retries with backoff."),
];

async function call(body: unknown, init: RequestInit = {}) {
	const response = await handleMcp(
		new Request("https://cloudflarepatterns.com/mcp", { method: "POST", body: JSON.stringify(body), ...init }),
		async () => PATTERNS,
	);
	return { status: response.status, json: response.status === 202 || response.status === 405 ? null : await response.json() };
}

function tool(name: string, args: Record<string, unknown> = {}) {
	return call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
}

describe("mcp", () => {
	test("initialize echoes a known protocol version and describes the server", async () => {
		const { json } = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
		expect(json.result.protocolVersion).toBe("2025-03-26");
		expect(json.result.serverInfo.name).toBe("cloudflare-patterns");
		expect(json.result.capabilities.tools).toBeDefined();
		expect(json.result.instructions).toContain("search_patterns");
	});

	test("initialize answers an unknown protocol version with the newest one", async () => {
		const { json } = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
		expect(json.result.protocolVersion).toBe("2025-06-18");
	});

	test("tools/list names the three tools", async () => {
		const { json } = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		expect(json.result.tools.map((t: { name: string }) => t.name)).toEqual(["search_patterns", "get_pattern", "list_services"]);
	});

	test("search_patterns ranks a title match first", async () => {
		const { json } = await tool("search_patterns", { query: "background jobs" });
		expect(json.result.structuredContent.patterns[0].slug).toBe("cloudflare-queues-background-jobs");
		expect(json.result.structuredContent.total).toBe(1);
	});

	test("search_patterns searches the README too", async () => {
		const { json } = await tool("search_patterns", { query: "backoff" });
		expect(json.result.structuredContent.patterns.map((p: { slug: string }) => p.slug)).toEqual(["cloudflare-queues-background-jobs"]);
	});

	test("search_patterns filters by product, with or without Cloudflare and the plural", async () => {
		for (const service of ["Durable Objects", "durable object", "Cloudflare Durable Objects"]) {
			const { json } = await tool("search_patterns", { service });
			expect(json.result.structuredContent.patterns.map((p: { slug: string }) => p.slug)).toEqual(["cloudflare-workers-rate-limiting"]);
		}
	});

	test("search_patterns with no query lists everything, up to the limit", async () => {
		const { json } = await tool("search_patterns", { limit: 1 });
		expect(json.result.structuredContent.total).toBe(2);
		expect(json.result.structuredContent.patterns).toHaveLength(1);
	});

	test("get_pattern returns the files, the README and the deploy links", async () => {
		const { json } = await tool("get_pattern", { slug: "cloudflare-queues-background-jobs" });
		const value = json.result.structuredContent;
		expect(value.files[0].path).toBe("src/index.ts");
		expect(value.readme).toBe("Retries with backoff.");
		expect(value.degit).toContain("npx degit");
	});

	test("get_pattern with an unknown slug is a tool error, not a protocol error", async () => {
		const { json } = await tool("get_pattern", { slug: "nope" });
		expect(json.result.isError).toBe(true);
		expect(json.result.content[0].text).toContain("search_patterns");
	});

	test("list_services counts the patterns per product", async () => {
		const { json } = await tool("list_services");
		expect(json.result.structuredContent.services[0]).toEqual({ name: "Cloudflare Workers", patterns: 2 });
	});

	test("prompts/get puts the goal in the prompt", async () => {
		const { json } = await call({ jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "build_on_cloudflare", arguments: { goal: "a status page" } } });
		expect(json.result.messages[0].content.text).toContain("a status page");
	});

	test("an unknown tool, prompt or method gets the right JSON-RPC error", async () => {
		expect((await tool("nope")).json.error.code).toBe(-32602);
		expect((await call({ jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "nope" } })).json.error.code).toBe(-32602);
		expect((await call({ jsonrpc: "2.0", id: 1, method: "resources/list" })).json.error.code).toBe(-32601);
	});

	test("a notification gets 202 and no body", async () => {
		expect((await call({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
	});

	test("a batch gets an array, and more than five messages are refused", async () => {
		const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
		expect(Array.isArray((await call([ping, { ...ping, id: 2 }])).json)).toBe(true);
		expect((await call(Array.from({ length: 6 }, (_, i) => ({ ...ping, id: i })))).status).toBe(400);
	});

	test("bad JSON is a parse error, GET is refused and a large body is refused", async () => {
		const bad = await handleMcp(new Request("https://x/mcp", { method: "POST", body: "{" }), async () => PATTERNS);
		expect(bad.status).toBe(400);
		const get = await handleMcp(new Request("https://x/mcp"), async () => PATTERNS);
		expect(get.status).toBe(405);
		const big = await handleMcp(new Request("https://x/mcp", { method: "POST", body: "x".repeat(70 * 1024) }), async () => PATTERNS);
		expect(big.status).toBe(413);
	});
});

describe("mcp events", () => {
	async function observed(body: unknown) {
		const events: { type: string; data: Record<string, unknown> }[] = [];
		let clock = 0;
		await handleMcp(
			new Request("https://x/mcp", { method: "POST", body: JSON.stringify(body) }),
			async () => PATTERNS,
			(type, data) => events.push({ type, data: data as Record<string, unknown> }),
			() => (clock += 5),
		);
		return events;
	}

	test("initialize records the client name and version", async () => {
		const events = await observed({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "2.1.0" } } });
		expect(events).toEqual([{ type: "mcp_server.initialized", data: { protocolVersion: "2025-06-18", mcpClientName: "claude-code", mcpClientVersion: "2.1.0" } }]);
	});

	test("a search records counts, never the query text", async () => {
		const events = await observed({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_patterns", arguments: { query: "secret project background jobs" } } });
		expect(events[0]).toEqual({ type: "mcp_tool.called", data: { tool: "search_patterns", outcome: "ok", durationMs: 5, queryLength: 30, resultCount: 1, service: null } });
		expect(JSON.stringify(events)).not.toContain("secret");
	});

	test("a service filter is kept only when a pattern uses it", async () => {
		const known = await observed({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_patterns", arguments: { service: "Queues" } } });
		const unknown = await observed({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_patterns", arguments: { service: "my email address" } } });
		expect(known[0]?.data.service).toBe("Queues");
		expect(unknown[0]?.data.service).toBeNull();
	});

	test("get_pattern records a known slug, and null with an error for an unknown one", async () => {
		const found = await observed({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_pattern", arguments: { slug: "cloudflare-queues-background-jobs" } } });
		const missing = await observed({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_pattern", arguments: { slug: "anything a user typed" } } });
		expect(found[0]?.data).toMatchObject({ slug: "cloudflare-queues-background-jobs", outcome: "ok" });
		expect(missing[0]?.data).toMatchObject({ slug: null, outcome: "error" });
	});

	test("an unknown tool is recorded as unknown", async () => {
		const events = await observed({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rm_rf", arguments: {} } });
		expect(events[0]?.data).toMatchObject({ tool: "unknown", outcome: "error" });
	});

	test("a prompt records whether a goal was given", async () => {
		const events = await observed({ jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "build_on_cloudflare", arguments: { goal: "a todo app" } } });
		expect(events).toEqual([{ type: "mcp_prompt.requested", data: { prompt: "build_on_cloudflare", hasGoal: true } }]);
	});
});
