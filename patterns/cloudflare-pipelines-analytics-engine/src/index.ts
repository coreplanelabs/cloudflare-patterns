import type { Pipeline } from "cloudflare:pipelines";

interface Env {
	EVENTS: Pipeline;
	STATS: AnalyticsEngineDataset;
	API_TOKEN: string;
	ACCOUNT_ID: string;
	AE_DATASET: string;
	AE_API_TOKEN: string;
	LAKE_BUCKET: string;
	LAKE_TABLE: string;
	R2_SQL_TOKEN: string;
}

interface Row {
	timestamp: string;
	type: string;
	path: string | null;
	country: string | null;
	durationMs: number | null;
	propNames: string[];
	propValues: string[];
}

const POINTS_PER_REQUEST = 200;
const MAX_SEND_BYTES = 4 * 1024 * 1024;
const MAX_BODY_BYTES = 1024 * 1024;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const INGEST_MARGIN_MS = 10 * 60 * 1000;
const GROUPS = { type: "blob1", path: "blob2", country: "blob3" } as const;

class BadRequest extends Error {}

const encoder = new TextEncoder();

const text = (value: unknown, max: number) => (typeof value === "string" && value ? value.slice(0, max) : null);
const aeString = (value: string) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
const sqlTime = (ms: number) => `CAST(${sqlString(new Date(ms).toISOString())} AS TIMESTAMP)`;

function toRow(input: unknown, request: Request): Row | null {
	if (typeof input !== "object" || input === null) return null;
	const event = input as Record<string, unknown>;
	const type = text(event.type, 64);
	if (!type) return null;
	const properties = typeof event.properties === "object" && event.properties !== null ? Object.entries(event.properties) : [];
	return {
		timestamp: new Date().toISOString(),
		type,
		path: text(event.path, 512),
		country: text(request.cf?.country, 2),
		durationMs: typeof event.durationMs === "number" && Number.isFinite(event.durationMs) ? event.durationMs : null,
		propNames: properties.slice(0, 50).map(([name]) => name.slice(0, 128)),
		propValues: properties.slice(0, 50).map(([, value]) => (typeof value === "string" ? value : JSON.stringify(value) ?? "").slice(0, 1024)),
	};
}

function chunks(rows: Row[]): Row[][] {
	const out: Row[][] = [[]];
	let size = 0;
	for (const row of rows) {
		const rowSize = encoder.encode(JSON.stringify(row)).byteLength + 1;
		if (size + rowSize > MAX_SEND_BYTES && out[out.length - 1]?.length) {
			out.push([]);
			size = 0;
		}
		out[out.length - 1]?.push(row);
		size += rowSize;
	}
	return out;
}

function writeSample(env: Env, rows: Row[]): void {
	const kept = Math.min(rows.length, POINTS_PER_REQUEST);
	const weight = rows.length / kept;
	try {
		for (let i = 0; i < kept; i++) {
			const row = rows[Math.floor((i * rows.length) / kept)] as Row;
			env.STATS.writeDataPoint({
				indexes: [row.type],
				blobs: [row.type, row.path ?? "", row.country ?? ""],
				doubles: [weight, row.durationMs ?? -1],
			});
		}
	} catch (error) {
		console.error("analytics engine write refused", { error: String(error) });
	}
}

async function ingest(request: Request, env: Env): Promise<Response> {
	if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw new BadRequest("body is larger than 1 MB");
	const body = await request.json().catch(() => null);
	const events = Array.isArray(body) ? body : [body];
	const rows = events.map((event) => toRow(event, request)).filter((row): row is Row => row !== null);
	if (!rows.length) throw new BadRequest('send an event or an array of events, each with a "type"');

	try {
		for (const chunk of chunks(rows)) await env.EVENTS.send(chunk as unknown as Record<string, unknown>[]);
	} catch (error) {
		console.error("pipeline send failed", { rows: rows.length, error: String(error) });
		return Response.json({ error: "events were not stored, retry the request" }, { status: 503 });
	}
	writeSample(env, rows);
	return Response.json({ accepted: rows.length, refused: events.length - rows.length }, { status: 202 });
}

async function query(url: string, token: string, body: string, contentType: string): Promise<Record<string, unknown>[]> {
	const response = await fetch(url, {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": contentType },
		body,
		signal: AbortSignal.timeout(30_000),
	});
	if (response.status === 404 && url.includes("r2-sql")) return [];
	const payload = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown>[]; result?: { rows?: Record<string, unknown>[] } };
	if (!response.ok) {
		console.error("query failed", { status: response.status });
		throw new Error(`query failed with ${response.status}`);
	}
	return payload.data ?? payload.result?.rows ?? [];
}

function window(params: URLSearchParams): { from: number; to: number } {
	const to = Number(params.get("to") ?? Date.now());
	const from = Number(params.get("from") ?? to - 24 * 60 * 60 * 1000);
	if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw new BadRequest("from and to are epoch milliseconds");
	return { from, to };
}

async function stats(params: URLSearchParams, env: Env): Promise<Response> {
	const { from, to } = window(params);
	if (from < Date.now() - RETENTION_MS) throw new BadRequest("Analytics Engine keeps 90 days; read older data from /events");
	const groupBy = (params.get("groupBy") ?? "type") as keyof typeof GROUPS;
	const column = GROUPS[groupBy];
	if (!column) throw new BadRequest(`groupBy is one of ${Object.keys(GROUPS).join(", ")}`);
	const weight = "double1 * _sample_interval";
	const sql = [
		`SELECT ${column} AS key, SUM(${weight}) AS events,`,
		`  SUM(if(double2 >= 0, double2 * ${weight}, 0)) / SUM(if(double2 >= 0, ${weight}, 0)) AS avgDurationMs`,
		`FROM ${env.AE_DATASET}`,
		`WHERE timestamp >= toDateTime(${Math.floor(from / 1000)}) AND timestamp < toDateTime(${Math.ceil(to / 1000)})`,
		...(params.get("type") ? [`  AND blob1 = ${aeString(params.get("type") as string)}`] : []),
		"GROUP BY key ORDER BY events DESC LIMIT 50 FORMAT JSON",
	].join("\n");
	const url = `https://api.cloudflare.com/client/v4/accounts/${env.ACCOUNT_ID}/analytics_engine/sql`;
	return Response.json({ source: "analytics-engine", groups: await query(url, env.AE_API_TOKEN, sql, "text/plain") });
}

async function events(params: URLSearchParams, env: Env): Promise<Response> {
	const { from, to } = window(params);
	const limit = Math.min(Math.max(Number(params.get("limit") ?? 100) || 100, 1), 1000);
	const where = [
		`"__ingest_ts" >= ${sqlTime(from - INGEST_MARGIN_MS)}`,
		`"__ingest_ts" < ${sqlTime(to + INGEST_MARGIN_MS)}`,
		`"timestamp" >= ${sqlTime(from)}`,
		`"timestamp" < ${sqlTime(to)}`,
	];
	const type = params.get("type");
	if (type) where.push(`"type" = ${sqlString(type)}`);
	const search = params.get("search");
	if (search) where.push(`strpos(lower("path"), ${sqlString(search.toLowerCase().slice(0, 256))}) > 0`);
	const sql = `SELECT * FROM ${env.LAKE_TABLE} WHERE ${where.join(" AND ")} ORDER BY "timestamp" DESC LIMIT ${limit}`;
	const url = `https://api.sql.cloudflarestorage.com/api/v1/accounts/${env.ACCOUNT_ID}/r2-sql/query/${env.LAKE_BUCKET}`;
	return Response.json({ source: "r2-sql", rows: await query(url, env.R2_SQL_TOKEN, JSON.stringify({ query: sql }), "application/json") });
}

export default {
	async fetch(request, env): Promise<Response> {
		const sent = encoder.encode(request.headers.get("authorization") ?? "");
		const expected = encoder.encode(`Bearer ${env.API_TOKEN}`);
		if (!env.API_TOKEN || sent.byteLength !== expected.byteLength || !crypto.subtle.timingSafeEqual(sent, expected)) {
			return Response.json({ error: "send the API token" }, { status: 401 });
		}
		const url = new URL(request.url);
		try {
			if (request.method === "POST" && url.pathname === "/events") return await ingest(request, env);
			if (request.method === "GET" && url.pathname === "/stats") return await stats(url.searchParams, env);
			if (request.method === "GET" && url.pathname === "/events") return await events(url.searchParams, env);
			return Response.json({ error: "not found" }, { status: 404 });
		} catch (error) {
			if (error instanceof BadRequest) return Response.json({ error: error.message }, { status: 400 });
			console.error("request failed", { path: url.pathname, error: String(error) });
			return Response.json({ error: "the store did not answer, try again" }, { status: 503 });
		}
	},
} satisfies ExportedHandler<Env>;
