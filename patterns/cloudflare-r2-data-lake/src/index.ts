import type { Pipeline } from "cloudflare:pipelines";
import { type LakeRow, LakeSendFailed, LakeWriter, SCHEMA_VERSION, toRow } from "./lake";

interface Env {
	EVENTS: Pipeline<LakeRow>;
	INGEST_TOKEN: string;
	ACCOUNT_ID: string;
	LAKE_BUCKET: string;
	LAKE_TABLE: string;
	R2_SQL_TOKEN: string;
	MAX_LAG_MINUTES: string;
}

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_EVENTS = 1000;
const HEARTBEAT = "lake.heartbeat";
const HOUR_MS = 60 * 60 * 1000;

class BadRequest extends Error {}

const encoder = new TextEncoder();

function authorised(request: Request, env: Env): boolean {
	if (!env.INGEST_TOKEN) return false;
	const sent = encoder.encode(request.headers.get("authorization") ?? "");
	const expected = encoder.encode(`Bearer ${env.INGEST_TOKEN}`);
	return sent.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(sent, expected);
}

async function readEvents(request: Request): Promise<unknown[]> {
	if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw new BadRequest("the body is larger than 1 MB");
	const text = await request.text();
	if (encoder.encode(text).byteLength > MAX_BODY_BYTES) throw new BadRequest("the body is larger than 1 MB");
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new BadRequest("the body is not JSON");
	}
	const events = Array.isArray(body) ? body : [body];
	if (!events.length) throw new BadRequest("send an event or an array of events");
	if (events.length > MAX_EVENTS) throw new BadRequest(`send at most ${MAX_EVENTS} events per request`);
	return events;
}

async function ingest(request: Request, env: Env): Promise<Response> {
	const events = await readEvents(request);
	const writer = new LakeWriter(env.EVENTS);
	const refused: { index: number; error: string }[] = [];
	const now = Date.now();
	events.forEach((event, index) => {
		const checked = toRow(event, now);
		if ("error" in checked) refused.push({ index, error: checked.error });
		else writer.add(checked.row);
	});
	if (!writer.pending) return Response.json({ accepted: 0, refused }, { status: 400 });

	try {
		const accepted = await writer.flush();
		return Response.json({ accepted, refused }, { status: 202 });
	} catch (error) {
		if (!(error instanceof LakeSendFailed)) throw error;
		console.error("lake send failed", { sent: error.sent, unsent: error.unsent, cause: String(error.cause) });
		return Response.json({ error: "some events were not stored; retry the same request with the same ids", sent: error.sent }, { status: 503 });
	}
}

const sqlTime = (ms: number) => `CAST('${new Date(ms).toISOString()}' AS TIMESTAMP)`;

async function newestHeartbeat(env: Env): Promise<number | null> {
	const now = Date.now();
	const query = [
		`SELECT MAX("timestamp") AS newest FROM ${env.LAKE_TABLE}`,
		`WHERE "__ingest_ts" >= ${sqlTime(now - HOUR_MS)} AND "type" = '${HEARTBEAT}' AND "tenantId" = 'system'`,
	].join(" ");
	const url = `https://api.sql.cloudflarestorage.com/api/v1/accounts/${env.ACCOUNT_ID}/r2-sql/query/${env.LAKE_BUCKET}`;
	const response = await fetch(url, {
		method: "POST",
		headers: { authorization: `Bearer ${env.R2_SQL_TOKEN}`, "content-type": "application/json" },
		body: JSON.stringify({ query }),
		signal: AbortSignal.timeout(30_000),
	});
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`R2 SQL answered ${response.status}`);
	const body = (await response.json()) as { result?: { rows?: { newest?: string | null }[] } };
	const newest = body.result?.rows?.[0]?.newest;
	return newest ? Date.parse(newest) : null;
}

async function freshness(env: Env): Promise<{ lagMinutes: number | null; healthy: boolean }> {
	const newest = await newestHeartbeat(env);
	if (newest === null) return { lagMinutes: null, healthy: false };
	const lagMinutes = Math.round(((Date.now() - newest) / 60_000) * 10) / 10;
	return { lagMinutes, healthy: lagMinutes <= Number(env.MAX_LAG_MINUTES) };
}

export default {
	async fetch(request, env): Promise<Response> {
		if (!authorised(request, env)) return Response.json({ error: "send the ingest token" }, { status: 401 });
		const url = new URL(request.url);
		try {
			if (request.method === "POST" && url.pathname === "/events") return await ingest(request, env);
			if (request.method === "GET" && url.pathname === "/freshness") return Response.json(await freshness(env));
			return Response.json({ error: "not found" }, { status: 404 });
		} catch (error) {
			if (error instanceof BadRequest) return Response.json({ error: error.message }, { status: 400 });
			console.error("request failed", { path: url.pathname, error: String(error) });
			return Response.json({ error: "the lake did not answer, try again" }, { status: 503 });
		}
	},

	async scheduled(controller, env): Promise<void> {
		const writer = new LakeWriter(env.EVENTS);
		writer.add({
			id: `heartbeat-${controller.scheduledTime}`,
			timestamp: new Date(controller.scheduledTime).toISOString(),
			version: SCHEMA_VERSION,
			type: HEARTBEAT,
			tenantId: "system",
			source: "cron",
			status: null,
			durationMs: null,
			attrNames: [],
			attrValues: [],
			numNames: [],
			numValues: [],
		});
		await writer.flush();

		const { lagMinutes, healthy } = await freshness(env);
		if (!healthy) console.error("lake is behind", { lagMinutes, maxLagMinutes: Number(env.MAX_LAG_MINUTES) });
		else console.log("lake is fresh", { lagMinutes });
	},
} satisfies ExportedHandler<Env>;
