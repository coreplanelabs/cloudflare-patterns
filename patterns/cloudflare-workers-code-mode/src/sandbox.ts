import { DynamicWorkerExecutor, type ResolvedProvider } from "@cloudflare/codemode";
import { findRoute, type LoadedSpec, loadSpec, type Route } from "./spec";

export interface Env {
	LOADER: WorkerLoader;
	API_BASE_URL: string;
	SPEC_URL: string;
	USER_AGENT: string;
	ALLOW_WRITES: string;
	API_TOKEN?: string;
}

const EXECUTION_TIMEOUT_MS = 30_000;
const REQUEST_BUDGET_MS = EXECUTION_TIMEOUT_MS - 1_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_RESULT_CHARS = 24_000;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const SANDBOX_PRELUDE = `
const { process, Cloudflare } = (() => {
  const hide = (target, key) => {
    if (!target) return;
    try { delete target[key]; } catch {}
    if (typeof target[key] === "undefined") return;
    try { Object.defineProperty(target, key, { value: undefined, configurable: true, writable: false }); } catch {}
  };
  hide(globalThis, "Cloudflare");
  const real = globalThis.process;
  if (!real) return { process: undefined, Cloudflare: undefined };
  for (const key of ["getBuiltinModule", "binding", "_linkedBinding", "dlopen"]) hide(real, key);
  try { Object.defineProperty(real, "env", { value: Object.freeze({}), configurable: true, writable: false }); } catch {}
  return { process: real, Cloudflare: undefined };
})();
`;

interface ToolText {
	content: { type: "text"; text: string }[];
	isError?: boolean;
}

interface RequestArgs {
	method: string;
	path: string;
	query?: Record<string, string | number | boolean>;
	body?: unknown;
}

function text(value: string, isError = false): ToolText {
	return { content: [{ type: "text", text: value }], ...(isError ? { isError } : {}) };
}

function capResult(value: unknown): string {
	const serialised = value === undefined ? "undefined" : (JSON.stringify(value, null, 2) ?? String(value));
	if (serialised.length <= MAX_RESULT_CHARS) return serialised;
	return `${serialised.slice(0, MAX_RESULT_CHARS)}\n\n[Cut at ${MAX_RESULT_CHARS} of ${serialised.length} characters. Return fewer fields, filter inside the code, or page through the results.]`;
}

function parseArgs(raw: unknown, base: string): RequestArgs {
	if (!raw || typeof raw !== "object") throw new Error("codemode.request() takes one object: { method, path, query?, body? }");
	const { method, query, body } = raw as Record<string, unknown>;
	let path = (raw as Record<string, unknown>).path;
	if (typeof path === "string" && path.startsWith(base)) path = path.slice(base.length);
	if (typeof method !== "string" || !METHODS.includes(method.toUpperCase())) throw new Error(`method must be one of ${METHODS.join(", ")}`);
	if (typeof path !== "string" || !path.startsWith("/")) throw new Error(`path must start with /, for example /alerts/types, or be a link that starts with ${base}`);
	const cleanQuery: Record<string, string | number | boolean> = {};
	if (query && typeof query === "object") {
		for (const [key, value] of Object.entries(query)) {
			if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") cleanQuery[key] = value;
		}
	}
	return { method: method.toUpperCase(), path, query: cleanQuery, body };
}

async function readBounded(response: Response): Promise<string | null> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_RESPONSE_BYTES) {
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

function apiHeaders(env: Env): Record<string, string> {
	return {
		"user-agent": env.USER_AGENT,
		...(env.API_TOKEN ? { authorization: `Bearer ${env.API_TOKEN}` } : {}),
	};
}

async function hostRequest(env: Env, routes: Route[], signal: AbortSignal, raw: unknown): Promise<unknown> {
	const base = env.API_BASE_URL.replace(/\/$/, "");
	const args = parseArgs(raw, base);
	const url = new URL(`${base}${args.path}`);
	const basePath = new URL(base).pathname.replace(/\/$/, "");
	const pathname = args.path.split("?")[0];
	if (url.pathname !== `${basePath}${pathname}`) throw new Error(`${args.path} has "." or ".." segments. Send the path as the spec writes it.`);
	const route = findRoute(routes, args.method, pathname);
	if (!route) throw new Error(`${args.method} ${pathname} is not in the API spec. Use the search tool to find the right path.`);
	const write = args.method !== "GET";
	if (write && env.ALLOW_WRITES !== "true") throw new Error(`${args.method} ${route.template} changes data, and this server only reads. Nothing was sent.`);
	if (signal.aborted) throw new Error("The execution budget ran out before this request was sent. Nothing was sent.");
	for (const [key, value] of Object.entries(args.query ?? {})) url.searchParams.set(key, String(value));
	let response: Response;
	try {
		response = await fetch(url, {
			method: args.method,
			headers: { ...apiHeaders(env), accept: "application/json", ...(args.body === undefined ? {} : { "content-type": "application/json" }) },
			body: args.body === undefined ? undefined : JSON.stringify(args.body),
			signal,
		});
	} catch (error) {
		if (signal.aborted) {
			throw new Error(write ? "The API did not answer within the budget. The write may have gone through: read the resource before you repeat it." : "The API did not answer within the budget.");
		}
		throw new Error(`The request failed: ${String(error)}`);
	}
	const body = await readBounded(response);
	console.log("relayed", { method: args.method, route: route.template, status: response.status });
	if (body === null) throw new Error(`The response was larger than ${MAX_RESPONSE_BYTES / 1024 / 1024} MB and was not read. Ask for less: a filter, a smaller limit or one page.`);
	if (!response.ok) throw new Error(`${args.method} ${route.template} answered ${response.status}: ${body.slice(0, 500)}`);
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}

function executor(env: Env): DynamicWorkerExecutor {
	return new DynamicWorkerExecutor({ loader: env.LOADER, timeout: EXECUTION_TIMEOUT_MS, globalOutbound: null });
}

async function run(env: Env, code: string, fns: ResolvedProvider["fns"]): Promise<ToolText> {
	const outcome = await executor(env)
		.execute(code, [{ name: "codemode", fns, prelude: SANDBOX_PRELUDE }])
		.catch((error: unknown) => ({ result: undefined, error: error instanceof Error ? error.message : String(error), logs: [] as string[] }));
	const logs = outcome.logs?.length ? `\n\nConsole:\n${outcome.logs.join("\n")}` : "";
	if (outcome.error) return text(`Error: ${outcome.error}${logs}`, true);
	return text(`${capResult(outcome.result)}${logs}`);
}

async function spec(env: Env): Promise<LoadedSpec | ToolText> {
	try {
		return await loadSpec(env.SPEC_URL, apiHeaders(env));
	} catch (error) {
		console.error("spec load failed", { error: String(error) });
		return text("The API spec could not be loaded, so the code did not run. Try again in a minute.", true);
	}
}

export async function runSearch(env: Env, code: string): Promise<ToolText> {
	const loaded = await spec(env);
	if ("content" in loaded) return loaded;
	return run(env, code, { spec: async () => loaded.spec });
}

export async function runExecute(env: Env, code: string): Promise<ToolText> {
	const loaded = await spec(env);
	if ("content" in loaded) return loaded;
	const { routes } = loaded;
	const signal = AbortSignal.timeout(REQUEST_BUDGET_MS);
	return run(env, code, { request: (raw) => hostRequest(env, routes, signal, raw) });
}
