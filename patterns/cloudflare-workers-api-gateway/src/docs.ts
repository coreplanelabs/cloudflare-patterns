import { type Env, matchRoute, type OpenAPISpec, SERVICES, type ServiceName } from "./routes";

const FRESH_MS = 5 * 60 * 1000;
const DEGRADED_MS = 15 * 1000;
const SPEC_TIMEOUT_MS = 3_000;

let cached: { spec: object; expires: number } | null = null;

async function load(env: Env, name: ServiceName): Promise<OpenAPISpec | null> {
	const service = env[name];
	if (!service) return null;
	try {
		return await Promise.race([
			service.getOpenAPISpec(),
			new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), SPEC_TIMEOUT_MS)),
		]);
	} catch (error) {
		console.warn("spec unavailable", { service: name, error: String(error) });
		return null;
	}
}

export async function mergedSpec(env: Env): Promise<object> {
	if (cached && Date.now() < cached.expires) return cached.spec;
	const specs = await Promise.all(SERVICES.map((name) => load(env, name)));
	const paths: OpenAPISpec["paths"] = {};
	const schemas: Record<string, unknown> = {};
	const missing: string[] = [];
	const unrouted: string[] = [];
	specs.forEach((spec, index) => {
		const name = SERVICES[index];
		if (!spec) {
			missing.push(name);
			return;
		}
		for (const [path, operations] of Object.entries(spec.paths)) {
			const route = matchRoute(path.replace(/\{[^}]+\}/g, "x"));
			if (route?.service !== name) unrouted.push(`${path} (${name})`);
			paths[path] = { ...paths[path], ...operations };
		}
		Object.assign(schemas, spec.components?.schemas);
	});
	if (unrouted.length) console.warn("paths the gateway does not route to their service", { unrouted });
	const spec = {
		openapi: "3.1.0",
		info: { title: "Example API", version: "1.0.0" },
		paths,
		components: { schemas },
		...(missing.length ? { "x-missing-services": missing } : {}),
		...(unrouted.length ? { "x-unrouted-paths": unrouted } : {}),
	};
	cached = { spec, expires: Date.now() + (missing.length ? DEGRADED_MS : FRESH_MS) };
	return spec;
}
