type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const METHODS = ["get", "post", "put", "patch", "delete"];
const KEPT_RESPONSES = ["200", "201", "204"];

export interface Route {
	method: string;
	template: string;
	pattern: RegExp;
}

export interface LoadedSpec {
	spec: JsonObject;
	routes: Route[];
}

function isObject(value: Json | undefined): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function lookup(root: JsonObject, ref: string): Json | undefined {
	if (!ref.startsWith("#/")) return undefined;
	let cursor: Json | undefined = root;
	for (const part of ref.slice(2).split("/")) {
		if (!isObject(cursor)) return undefined;
		cursor = cursor[part.replace(/~1/g, "/").replace(/~0/g, "~")];
	}
	return cursor;
}

function resolve(node: Json, root: JsonObject, seen: Set<string>): Json {
	if (Array.isArray(node)) return node.map((item) => resolve(item, root, seen));
	if (!isObject(node)) return node;
	const ref = node.$ref;
	if (typeof ref === "string") {
		if (seen.has(ref)) return { $ref: ref };
		const target = lookup(root, ref);
		if (target === undefined) return { $ref: ref };
		return resolve(target, root, new Set([...seen, ref]));
	}
	const out: JsonObject = {};
	for (const [key, value] of Object.entries(node)) {
		if (key === "example" || key === "examples") continue;
		out[key] = resolve(value, root, seen);
	}
	return out;
}

function trimOperation(operation: JsonObject): JsonObject {
	const { responses, ...rest } = operation;
	const kept: JsonObject = {};
	if (isObject(responses)) {
		for (const code of KEPT_RESPONSES) if (responses[code] !== undefined) kept[code] = responses[code];
	}
	return { ...rest, responses: kept };
}

function templatePattern(template: string): RegExp {
	const escaped = template
		.split(/(\{[^}]+\})/)
		.map((part) => (part.startsWith("{") ? "[^/]+" : part.replace(/[.*+?^$()|[\]\\]/g, "\\$&")))
		.join("");
	return new RegExp(`^${escaped}$`);
}

export function buildSpec(raw: JsonObject): LoadedSpec {
	const paths: JsonObject = {};
	const routes: Route[] = [];
	const rawPaths = isObject(raw.paths) ? raw.paths : {};
	for (const [template, item] of Object.entries(rawPaths)) {
		if (!isObject(item)) continue;
		const operations: JsonObject = {};
		for (const method of METHODS) {
			const operation = item[method];
			if (!isObject(operation)) continue;
			operations[method] = resolve(trimOperation({ ...operation, parameters: [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(operation.parameters) ? operation.parameters : [])] }), raw, new Set());
			routes.push({ method: method.toUpperCase(), template, pattern: templatePattern(template) });
		}
		if (Object.keys(operations).length) paths[template] = operations;
	}
	const info: JsonObject = isObject(raw.info) ? { title: raw.info.title ?? null, version: raw.info.version ?? null } : {};
	return { spec: { info, paths }, routes };
}

export function findRoute(routes: Route[], method: string, path: string): Route | undefined {
	const pathname = path.split("?")[0];
	return routes.find((route) => route.method === method && route.pattern.test(pathname));
}

let cached: Promise<LoadedSpec> | null = null;

export function loadSpec(url: string, headers: Record<string, string>): Promise<LoadedSpec> {
	cached ??= (async () => {
		const response = await fetch(url, { headers: { ...headers, accept: "application/json" } });
		if (!response.ok) throw new Error(`Loading the OpenAPI spec failed with status ${response.status}`);
		return buildSpec((await response.json()) as JsonObject);
	})().catch((error: unknown) => {
		cached = null;
		throw error;
	});
	return cached;
}
