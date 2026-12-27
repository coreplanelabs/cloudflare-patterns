interface Env {
	CACHE: KVNamespace;
	UPSTREAM_URL: string;
	UPSTREAM_TOKEN: string;
}

interface Entry {
	body: string;
	contentType: string;
	storedAt: number;
	freshUntil: number;
}

type Result = { entry: Entry; cache: "HIT" | "MISS" | "STALE" } | { error: string; status: number };

const FRESH_SECONDS = 300;
const STALE_SECONDS = 86_400;
const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_BATCH = 20;

async function cacheKey(path: string): Promise<string> {
	const url = new URL(path, "https://upstream.internal");
	url.searchParams.sort();
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url.pathname + url.search));
	return `api:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function readEntry(env: Env, key: string): Promise<Entry | null> {
	try {
		return await env.CACHE.get<Entry>(key, { type: "json" });
	} catch (error) {
		console.warn("cache read failed", { key, error: String(error) });
		return null;
	}
}

async function fetchUpstream(env: Env, key: string, path: string): Promise<Entry | { error: string; status: number }> {
	let response: Response;
	try {
		response = await fetch(new URL(path, env.UPSTREAM_URL), {
			headers: { authorization: `Bearer ${env.UPSTREAM_TOKEN}` },
			signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
		});
	} catch (error) {
		return { error: `upstream unreachable: ${String(error)}`, status: 502 };
	}
	if (!response.ok) {
		await response.body?.cancel();
		return { error: `upstream answered ${response.status}`, status: response.status === 429 ? 429 : 502 };
	}
	const now = Date.now();
	const entry: Entry = {
		body: await response.text(),
		contentType: response.headers.get("content-type") ?? "application/json",
		storedAt: now,
		freshUntil: now + FRESH_SECONDS * 1000,
	};
	await env.CACHE.put(key, JSON.stringify(entry), { expirationTtl: STALE_SECONDS }).catch((error) => {
		console.warn("cache write failed", { key, error: String(error) });
	});
	return entry;
}

async function cachedGet(env: Env, ctx: ExecutionContext, path: string): Promise<Result> {
	const key = await cacheKey(path);
	const cached = await readEntry(env, key);

	if (cached && cached.freshUntil > Date.now()) return { entry: cached, cache: "HIT" };

	if (cached) {
		ctx.waitUntil(
			fetchUpstream(env, key, path).then((result) => {
				if ("error" in result) console.warn("refresh failed, keeping stale entry", { path, error: result.error });
			}),
		);
		return { entry: cached, cache: "STALE" };
	}

	const fresh = await fetchUpstream(env, key, path);
	return "error" in fresh ? fresh : { entry: fresh, cache: "MISS" };
}

function coalesce<T>(inflight: Map<string, Promise<T>>, key: string, fn: () => Promise<T>): Promise<T> {
	const existing = inflight.get(key);
	if (existing) return existing;
	const promise = fn().finally(() => inflight.delete(key));
	inflight.set(key, promise);
	return promise;
}

function toResponse(result: Result): Response {
	if ("error" in result) {
		return Response.json({ error: "The upstream API did not answer. Retry shortly." }, { status: result.status });
	}
	const age = Math.floor((Date.now() - result.entry.storedAt) / 1000);
	return new Response(result.entry.body, {
		headers: { "content-type": result.entry.contentType, "x-cache": result.cache, age: String(age) },
	});
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const inflight = new Map<string, Promise<Result>>();
		const get = (path: string) => coalesce(inflight, path, () => cachedGet(env, ctx, path));

		if (request.method === "GET" && url.pathname.startsWith("/api/")) {
			return toResponse(await get(url.pathname.slice(4) + url.search));
		}

		if (request.method === "POST" && url.pathname === "/batch") {
			const body = (await request.json().catch(() => null)) as { paths?: unknown } | null;
			const paths = body?.paths;
			if (!Array.isArray(paths) || !paths.length || paths.length > MAX_BATCH || !paths.every((p) => typeof p === "string" && p.startsWith("/"))) {
				return Response.json({ error: `Send { paths: ["/..."] } with 1 to ${MAX_BATCH} paths.` }, { status: 400 });
			}
			const results = await Promise.all(paths.map((path: string) => get(path)));
			return Response.json(
				results.map((result, i) =>
					"error" in result
						? { path: paths[i], status: result.status, error: result.error }
						: { path: paths[i], cache: result.cache, body: result.entry.body },
				),
			);
		}

		return Response.json({ error: "Not found." }, { status: 404 });
	},
} satisfies ExportedHandler<Env>;
