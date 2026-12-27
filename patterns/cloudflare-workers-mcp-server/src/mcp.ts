import { TOOL_DEFINITIONS, TOOLS, toolError, validate } from "./tools";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 5;

const SERVER_INFO = { name: "help-center", title: "Help center", version: "1.0.0" };

const INSTRUCTIONS =
	"This server reads the help center articles. search_docs finds articles by keywords, get_doc reads one in full and list_topics lists what the help center covers. Cite an article's url when you use it.";

type JsonRpcId = string | number | null;

interface JsonRpcMessage {
	jsonrpc?: unknown;
	id?: unknown;
	method?: unknown;
	params?: unknown;
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function result(id: JsonRpcId, value: unknown) {
	return { jsonrpc: "2.0", id, result: value };
}

function failure(id: JsonRpcId, code: number, message: string) {
	return { jsonrpc: "2.0", id, error: { code, message } };
}

function callTool(name: string, args: Record<string, unknown>) {
	const tool = TOOLS.get(name);
	if (!tool) return null;
	const problem = validate(tool.inputSchema, args);
	if (problem) return toolError(problem);
	return tool.run(args);
}

function handleMessage(message: JsonRpcMessage): object | null {
	const id: JsonRpcId = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
	const isNotification = message.id === undefined;
	if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return isNotification ? null : failure(id, -32600, "Invalid request");
	if (isNotification) return null;
	const params = record(message.params);
	switch (message.method) {
		case "initialize": {
			const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
			return result(id, {
				protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: SERVER_INFO,
				instructions: INSTRUCTIONS,
			});
		}
		case "ping":
			return result(id, {});
		case "tools/list":
			return result(id, { tools: TOOL_DEFINITIONS });
		case "tools/call": {
			const name = typeof params.name === "string" ? params.name : "";
			if (!name) return failure(id, -32602, "Missing tool name");
			try {
				const output = callTool(name, record(params.arguments));
				return output ? result(id, output) : failure(id, -32602, `Unknown tool ${name.slice(0, 100)}`);
			} catch (error) {
				console.error("tool failed", { tool: name, error: String(error) });
				return failure(id, -32603, "Internal error");
			}
		}
		default:
			return failure(id, -32601, "Method not found");
	}
}

async function readBoundedText(request: Request, limit: number): Promise<string | null> {
	const declared = Number(request.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > limit) return null;
	if (!request.body) return "";
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}

export async function handleMcp(request: Request): Promise<Response> {
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST, OPTIONS" } });
	const text = await readBoundedText(request, MAX_BODY_BYTES);
	if (text === null) return Response.json(failure(null, -32600, "The request body is larger than 64 KB"), { status: 413 });
	let payload: unknown;
	try {
		payload = JSON.parse(text);
	} catch {
		return Response.json(failure(null, -32700, "Parse error"), { status: 400 });
	}
	const messages = Array.isArray(payload) ? payload : [payload];
	if (!messages.length) return Response.json(failure(null, -32600, "Invalid request"), { status: 400 });
	if (messages.length > MAX_BATCH) return Response.json(failure(null, -32600, `Send at most ${MAX_BATCH} messages in one batch`), { status: 400 });
	const responses = messages.map((message) => handleMessage(record(message))).filter((response) => response !== null);
	if (!responses.length) return new Response(null, { status: 202 });
	return Response.json(Array.isArray(payload) ? responses : responses[0]);
}
