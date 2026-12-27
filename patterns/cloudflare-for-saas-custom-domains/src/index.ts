interface Env {
	DB: D1Database;
	CLOUDFLARE_API_TOKEN: string;
	ADMIN_TOKEN: string;
	SAAS_ZONE_ID: string;
	CNAME_TARGET: string;
	APP_HOST: string;
}

interface Tenant {
	id: string;
	name: string;
	headline: string;
}

interface HostnameRow {
	hostname: string;
	tenant_id: string;
	cloudflare_id: string;
	status: string;
	ssl_status: string;
}

interface DnsRecord {
	type: "CNAME" | "TXT";
	name: string;
	value: string;
}

interface CustomHostname {
	id: string;
	hostname: string;
	status?: string;
	verification_errors?: string[];
	ssl?: {
		status?: string;
		validation_errors?: { message?: string }[];
		validation_records?: { txt_name?: string; txt_value?: string }[];
	};
	ownership_verification?: { type?: string; name?: string; value?: string };
}

interface Envelope {
	success?: boolean;
	result?: CustomHostname | null;
	errors?: { code?: number; message?: string }[];
}

interface ApiCall {
	status: number;
	body: Envelope | null;
}

const MAX_HOSTNAMES_PER_TENANT = 5;
const EDGE_CACHE_SECONDS = 300;
const MEMORY_TTL_MS = 60_000;
const MEMORY_LIMIT = 1_000;
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const DCV_PATHS = ["/.well-known/acme-challenge/", "/.well-known/pki-validation/"];
const ROUTE = /^\/api\/tenants\/([a-z0-9-]{1,64})\/hostnames(?:\/([^/]+))?$/;

const memory = new Map<string, { tenant: Tenant; expiresAt: number }>();

class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function authorised(request: Request, env: Env): boolean {
	if (!env.ADMIN_TOKEN) return false;
	const given = new TextEncoder().encode(request.headers.get("authorization") ?? "");
	const expected = new TextEncoder().encode(`Bearer ${env.ADMIN_TOKEN}`);
	return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
}

function normaliseHostname(input: unknown, env: Env): string {
	const host = typeof input === "string" ? input.trim().toLowerCase().replace(/\.$/, "") : "";
	if (!HOSTNAME.test(host)) throw new HttpError(400, "Send a hostname such as status.yourcompany.com.");
	const apex = env.CNAME_TARGET.split(".").slice(1).join(".");
	if (host === apex || host.endsWith(`.${apex}`)) throw new HttpError(400, `Hostnames on ${apex} are ours. Use a domain you own.`);
	return host;
}

async function callApi(env: Env, path: string, init: RequestInit = {}): Promise<ApiCall> {
	if (!env.CLOUDFLARE_API_TOKEN || !env.SAAS_ZONE_ID) throw new HttpError(503, "Custom domains are not configured.");
	let response: Response;
	try {
		response = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.SAAS_ZONE_ID}/custom_hostnames${path}`, {
			...init,
			headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
		});
	} catch (error) {
		console.error("cloudflare api unreachable", { path, error: String(error) });
		throw new HttpError(502, "Cloudflare did not answer. Try again in a minute.");
	}
	const body = (await response.json().catch(() => null)) as Envelope | null;
	return { status: response.status, body };
}

function apiFailure(action: string, call: ApiCall): HttpError {
	console.error(`cloudflare api did not ${action}`, { status: call.status, errors: call.body?.errors });
	return new HttpError(502, `Cloudflare did not ${action}. Try again in a few minutes.`);
}

function succeeded(call: ApiCall): CustomHostname | null {
	return call.status >= 200 && call.status < 300 && call.body?.success && call.body.result?.id ? call.body.result : null;
}

async function createCustomHostname(env: Env, hostname: string): Promise<CustomHostname> {
	const call = await callApi(env, "", {
		method: "POST",
		body: JSON.stringify({ hostname, ssl: { method: "http", type: "dv" } }),
	});
	const created = succeeded(call);
	if (created) return created;
	if (call.status === 409) throw new HttpError(409, "Cloudflare already has this hostname on the zone.");
	throw apiFailure("add the hostname", call);
}

async function readCustomHostname(env: Env, id: string): Promise<CustomHostname | null> {
	const call = await callApi(env, `/${encodeURIComponent(id)}`);
	const found = succeeded(call);
	if (found) return found;
	if (call.status === 404) return null;
	throw apiFailure("return the hostname", call);
}

async function deleteCustomHostname(env: Env, id: string): Promise<void> {
	const call = await callApi(env, `/${encodeURIComponent(id)}`, { method: "DELETE" });
	if ((call.status >= 200 && call.status < 300) || call.status === 404) return;
	throw apiFailure("remove the hostname", call);
}

function describe(env: Env, hostname: string, result: CustomHostname | null) {
	const records: DnsRecord[] = [{ type: "CNAME", name: hostname, value: env.CNAME_TARGET }];
	const ownership = result?.ownership_verification;
	if (ownership?.type === "txt" && ownership.name && ownership.value) {
		records.push({ type: "TXT", name: ownership.name, value: ownership.value });
	}
	for (const record of result?.ssl?.validation_records ?? []) {
		if (record.txt_name && record.txt_value) records.push({ type: "TXT", name: record.txt_name, value: record.txt_value });
	}
	return {
		hostname,
		status: result ? (result.status ?? "pending") : "missing",
		sslStatus: result ? (result.ssl?.status ?? "initializing") : "missing",
		errors: [...(result?.verification_errors ?? []), ...(result?.ssl?.validation_errors ?? []).flatMap((e) => (e.message ? [e.message] : []))],
		records,
	};
}

async function storeStatus(env: Env, hostname: string, result: CustomHostname, now: number): Promise<void> {
	await env.DB.prepare("UPDATE hostnames SET cloudflare_id = ?, status = ?, ssl_status = ?, updated_at = ? WHERE hostname = ?")
		.bind(result.id, result.status ?? "pending", result.ssl?.status ?? "initializing", now, hostname)
		.run();
}

async function addHostname(request: Request, env: Env, tenantId: string): Promise<Response> {
	const body = (await request.json().catch(() => null)) as { hostname?: unknown } | null;
	const hostname = normaliseHostname(body?.hostname, env);
	const now = Date.now();

	const tenant = await env.DB.prepare("SELECT id FROM tenants WHERE id = ?").bind(tenantId).first();
	if (!tenant) throw new HttpError(404, "No such tenant.");

	const existing = await env.DB.prepare("SELECT * FROM hostnames WHERE hostname = ?").bind(hostname).first<HostnameRow>();
	if (existing && existing.tenant_id !== tenantId) throw new HttpError(409, "Another tenant already uses this hostname.");

	if (existing) {
		const current = await readCustomHostname(env, existing.cloudflare_id);
		const result = current ?? (await createCustomHostname(env, hostname));
		await storeStatus(env, hostname, result, now);
		return json(describe(env, hostname, result), current ? 200 : 201);
	}

	const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM hostnames WHERE tenant_id = ?").bind(tenantId).first<number>("n");
	if ((count ?? 0) >= MAX_HOSTNAMES_PER_TENANT) {
		throw new HttpError(409, `A tenant can have up to ${MAX_HOSTNAMES_PER_TENANT} hostnames. Remove one first.`);
	}

	const created = await createCustomHostname(env, hostname);
	try {
		await env.DB.prepare(
			"INSERT INTO hostnames (hostname, tenant_id, cloudflare_id, status, ssl_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
			.bind(hostname, tenantId, created.id, created.status ?? "pending", created.ssl?.status ?? "initializing", now, now)
			.run();
	} catch (error) {
		console.error("could not store a custom hostname, removing it from Cloudflare", { hostname, error: String(error) });
		await deleteCustomHostname(env, created.id).catch((cleanup) =>
			console.error("orphaned custom hostname", { hostname, id: created.id, error: String(cleanup) }),
		);
		throw new HttpError(500, "Could not save the hostname. Try again.");
	}
	return json(describe(env, hostname, created), 201);
}

async function ownedRow(env: Env, tenantId: string, hostname: string): Promise<HostnameRow | null> {
	return env.DB.prepare("SELECT * FROM hostnames WHERE hostname = ? AND tenant_id = ?").bind(hostname, tenantId).first<HostnameRow>();
}

async function hostnameStatus(env: Env, tenantId: string, hostname: string): Promise<Response> {
	const row = await ownedRow(env, tenantId, hostname);
	if (!row) throw new HttpError(404, "This tenant has no such hostname.");
	const result = await readCustomHostname(env, row.cloudflare_id);
	if (result) {
		await storeStatus(env, hostname, result, Date.now());
	} else {
		await env.DB.prepare("UPDATE hostnames SET status = 'missing', ssl_status = 'missing', updated_at = ? WHERE hostname = ?")
			.bind(Date.now(), hostname)
			.run();
	}
	return json(describe(env, hostname, result));
}

async function removeHostname(env: Env, ctx: ExecutionContext, tenantId: string, hostname: string): Promise<Response> {
	const row = await ownedRow(env, tenantId, hostname);
	if (row) {
		await deleteCustomHostname(env, row.cloudflare_id);
		await env.DB.prepare("DELETE FROM hostnames WHERE hostname = ?").bind(hostname).run();
	}
	memory.delete(hostname);
	ctx.waitUntil(caches.default.delete(lookupKey(env, hostname)));
	return new Response(null, { status: 204 });
}

async function handleApi(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
	const match = url.pathname.match(ROUTE);
	if (!match) return json({ error: "Not found" }, 404);
	if (!authorised(request, env)) return json({ error: "Unauthorised" }, 401);

	const tenantId = match[1];
	const segment = match[2];
	try {
		if (!segment) {
			if (request.method === "POST") return await addHostname(request, env, tenantId);
			return json({ error: "Method not allowed" }, 405);
		}
		let raw: string;
		try {
			raw = decodeURIComponent(segment);
		} catch {
			throw new HttpError(400, "The hostname in the path is not valid.");
		}
		const hostname = normaliseHostname(raw, env);
		if (request.method === "GET") return await hostnameStatus(env, tenantId, hostname);
		if (request.method === "DELETE") return await removeHostname(env, ctx, tenantId, hostname);
		return json({ error: "Method not allowed" }, 405);
	} catch (error) {
		if (error instanceof HttpError) return json({ error: error.message }, error.status);
		console.error("hostname api failed", { path: url.pathname, error: String(error) });
		return json({ error: "Something went wrong on our side. Try again." }, 500);
	}
}

function lookupKey(env: Env, hostname: string): string {
	return `https://${env.APP_HOST}/__tenant-for-host/${encodeURIComponent(hostname)}`;
}

function remember(hostname: string, tenant: Tenant, now: number): void {
	if (memory.size >= MEMORY_LIMIT) {
		const oldest = memory.keys().next().value;
		if (oldest !== undefined) memory.delete(oldest);
	}
	memory.set(hostname, { tenant, expiresAt: now + MEMORY_TTL_MS });
}

async function tenantForHost(env: Env, ctx: ExecutionContext, hostname: string): Promise<Tenant | null> {
	const now = Date.now();
	const remembered = memory.get(hostname);
	if (remembered && remembered.expiresAt > now) return remembered.tenant;
	memory.delete(hostname);

	const key = lookupKey(env, hostname);
	const cached = await caches.default.match(key);
	if (cached) {
		const tenant = (await cached.json().catch(() => null)) as Tenant | null;
		if (tenant?.id) {
			remember(hostname, tenant, now);
			return tenant;
		}
	}

	const tenant = await env.DB.prepare(
		"SELECT t.id, t.name, t.headline FROM hostnames h JOIN tenants t ON t.id = h.tenant_id WHERE h.hostname = ?",
	)
		.bind(hostname)
		.first<Tenant>();
	if (!tenant) return null;

	remember(hostname, tenant, now);
	ctx.waitUntil(
		caches.default.put(key, Response.json(tenant, { headers: { "cache-control": `public, max-age=${EDGE_CACHE_SECONDS}` } })),
	);
	return tenant;
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function renderPage(tenant: Tenant): Response {
	const name = escapeHtml(tenant.name);
	const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} status</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1rem">
<h1>${name}</h1>
<p>${escapeHtml(tenant.headline)}</p>
</body>
</html>`;
	return new Response(html, {
		headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" },
	});
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const host = url.hostname.toLowerCase();

		if (DCV_PATHS.some((path) => url.pathname.startsWith(path))) return fetch(request);
		if (host === env.APP_HOST || host.endsWith(".workers.dev")) return handleApi(request, env, ctx, url);
		if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });

		let tenant: Tenant | null;
		try {
			tenant = await tenantForHost(env, ctx, host);
		} catch (error) {
			console.error("tenant lookup failed", { host, error: String(error) });
			return new Response("This page is unavailable right now. Try again in a minute.", { status: 503 });
		}
		if (!tenant) return new Response("No site uses this hostname.", { status: 404 });
		return renderPage(tenant);
	},
} satisfies ExportedHandler<Env>;
