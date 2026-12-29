interface Env {
	DB: D1Database;
	CACHE: KVNamespace;
	ADMIN_TOKEN: string;
}

interface Product {
	id: string;
	name: string;
	priceCents: number;
	updatedAt: number;
}

type Cached = { product: Product } | { product: null };
type Source = "memory" | "edge" | "kv" | "d1";

const MEMORY_TTL_MS = 30_000;
const MEMORY_MAX = 1000;
const EDGE_TTL_SECONDS = 60;
const KV_CACHE_TTL_SECONDS = 60;

const memory = new Map<string, { value: Cached; expires: number }>();

const kvKey = (id: string) => `product:${id}`;
const edgeKey = (id: string) => `https://cache.internal/products/${encodeURIComponent(id)}`;

function remember(id: string, value: Cached) {
	if (memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value as string);
	memory.set(id, { value, expires: Date.now() + MEMORY_TTL_MS });
}

async function readEdge(id: string): Promise<Cached | null> {
	try {
		const response = await caches.default.match(edgeKey(id));
		return response ? ((await response.json()) as Cached) : null;
	} catch {
		return null;
	}
}

async function writeEdge(id: string, value: Cached): Promise<void> {
	const body = JSON.stringify(value);
	const headers = { "content-type": "application/json", "cache-control": `max-age=${EDGE_TTL_SECONDS}` };
	await caches.default.put(edgeKey(id), new Response(body, { headers })).catch((error) => {
		console.warn("edge cache write failed", { id, error: String(error) });
	});
}

async function readD1(env: Env, id: string): Promise<Cached> {
	const row = await env.DB.prepare("SELECT id, name, price_cents, updated_at FROM products WHERE id = ?")
		.bind(id)
		.first<{ id: string; name: string; price_cents: number; updated_at: number }>();
	if (!row) return { product: null };
	return { product: { id: row.id, name: row.name, priceCents: row.price_cents, updatedAt: row.updated_at } };
}

async function getProduct(env: Env, ctx: ExecutionContext, id: string): Promise<{ value: Cached; source: Source }> {
	const inMemory = memory.get(id);
	if (inMemory && inMemory.expires > Date.now()) return { value: inMemory.value, source: "memory" };

	const atEdge = await readEdge(id);
	if (atEdge) {
		remember(id, atEdge);
		return { value: atEdge, source: "edge" };
	}

	try {
		const inKv = await env.CACHE.get<Cached>(kvKey(id), { type: "json", cacheTtl: KV_CACHE_TTL_SECONDS });
		if (inKv?.product) {
			remember(id, inKv);
			ctx.waitUntil(writeEdge(id, inKv));
			return { value: inKv, source: "kv" };
		}
	} catch (error) {
		console.warn("KV read failed, reading D1", { id, error: String(error) });
	}

	const value = await readD1(env, id);
	remember(id, value);
	ctx.waitUntil(writeEdge(id, value));
	if (value.product) {
		ctx.waitUntil(
			env.CACHE.put(kvKey(id), JSON.stringify(value)).catch((error) => {
				console.warn("KV write failed", { id, error: String(error) });
			}),
		);
	}
	return { value, source: "d1" };
}

async function putProduct(env: Env, id: string, input: { name: string; priceCents: number }): Promise<Product> {
	const product: Product = { id, ...input, updatedAt: Date.now() };
	await env.DB.prepare(
		`INSERT INTO products (id, name, price_cents, updated_at) VALUES (?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET name = excluded.name, price_cents = excluded.price_cents, updated_at = excluded.updated_at`,
	)
		.bind(product.id, product.name, product.priceCents, product.updatedAt)
		.run();
	await env.CACHE.put(kvKey(id), JSON.stringify({ product } satisfies Cached));
	memory.delete(id);
	await caches.default.delete(edgeKey(id)).catch(() => false);
	return product;
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const match = new URL(request.url).pathname.match(/^\/products\/([A-Za-z0-9_-]{1,64})$/);
		if (!match) return Response.json({ error: "Not found." }, { status: 404 });
		const id = match[1];

		if (request.method === "GET") {
			try {
				const { value, source } = await getProduct(env, ctx, id);
				const headers = { "x-cache-source": source };
				if (!value.product) return Response.json({ error: "No such product." }, { status: 404, headers });
				return Response.json(value.product, { headers });
			} catch (error) {
				console.error("product lookup failed", { id, error: String(error) });
				return Response.json({ error: "Temporarily unavailable. Retry shortly." }, { status: 503, headers: { "retry-after": "5" } });
			}
		}

		if (request.method === "PUT") {
			if (!env.ADMIN_TOKEN || request.headers.get("authorization") !== `Bearer ${env.ADMIN_TOKEN}`) {
				return Response.json({ error: "Unauthorized." }, { status: 401 });
			}
			const body = (await request.json().catch(() => null)) as { name?: unknown; priceCents?: unknown } | null;
			if (typeof body?.name !== "string" || !Number.isInteger(body.priceCents)) {
				return Response.json({ error: "Send { name, priceCents }." }, { status: 400 });
			}
			return Response.json(await putProduct(env, id, { name: body.name, priceCents: body.priceCents as number }));
		}

		return Response.json({ error: "Method not allowed." }, { status: 405 });
	},
} satisfies ExportedHandler<Env>;
