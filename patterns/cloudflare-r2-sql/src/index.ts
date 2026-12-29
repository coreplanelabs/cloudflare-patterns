import { type Attempts, R2Sql, type R2SqlFailure, type R2SqlResult } from "./r2-sql";

interface Env {
	ACCOUNT_ID: string;
	LAKE_BUCKET: string;
	LAKE_TABLE: string;
	R2_SQL_TOKEN: string;
	API_TOKEN: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 31 * DAY_MS;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
const INGEST_MARGIN_MS = 10 * 60 * 1000;
const TYPE = /^[A-Za-z0-9_.:-]{1,64}$/;

class Refused extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

const encoder = new TextEncoder();
const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
const sqlTime = (ms: number) => `CAST(${sqlString(new Date(ms).toISOString())} AS TIMESTAMP)`;

function window(params: URLSearchParams): { from: number; to: number } {
	const to = Number(params.get("to") ?? Date.now());
	const from = Number(params.get("from") ?? to - DAY_MS);
	if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw new Refused(400, "from and to are epoch milliseconds, from first");
	if (to - from > MAX_WINDOW_MS) throw new Refused(400, "the window is at most 31 days");
	return { from, to };
}

function timeBounds({ from, to }: { from: number; to: number }): string[] {
	return [
		`"__ingest_ts" >= ${sqlTime(from - INGEST_MARGIN_MS)}`,
		`"__ingest_ts" < ${sqlTime(to + INGEST_MARGIN_MS)}`,
		`"timestamp" >= ${sqlTime(from)}`,
		`"timestamp" < ${sqlTime(to)}`,
	];
}

async function run(env: Env, sql: string, attempts: Attempts, name: string): Promise<R2SqlResult> {
	const client = new R2Sql({ accountId: env.ACCOUNT_ID, bucket: env.LAKE_BUCKET, token: env.R2_SQL_TOKEN });
	const outcome = await client.query(sql, attempts);
	if (outcome.ok) {
		const { bytesScanned, elapsedMs, rows } = outcome.result;
		console.log("r2 sql query", { name, bytesScanned, elapsedMs, rows: rows.length });
		return outcome.result;
	}
	console.warn("r2 sql query failed", { name, failure: outcome.failure.kind, status: "status" in outcome.failure ? outcome.failure.status : null });
	return answerFor(outcome.failure);
}

function answerFor(failure: R2SqlFailure): R2SqlResult {
	switch (failure.kind) {
		case "not_found":
			return { columns: [], rows: [], bytesScanned: 0, elapsedMs: 0 };
		case "shed":
			throw new Refused(503, "the lake is busy, try again in a few seconds");
		case "too_large":
			throw new Refused(400, "the result is larger than 8 MB; lower the limit or narrow the window");
		case "unreachable":
			throw new Refused(503, "the lake did not answer in 30 seconds; narrow the window");
		case "rejected":
			throw failure.status >= 400 && failure.status < 500 && failure.status !== 401 && failure.status !== 403
				? new Refused(400, "the query was rejected; check the filters")
				: new Refused(502, "the lake could not run the query");
	}
}

async function listEvents(env: Env, params: URLSearchParams): Promise<Response> {
	const bounds = window(params);
	const where = timeBounds(bounds);
	const type = params.get("type");
	if (type !== null) {
		if (!TYPE.test(type)) throw new Refused(400, "type is 1 to 64 letters, digits or _.:-");
		where.push(`"type" = ${sqlString(type)}`);
	}
	const limit = Number(params.get("limit") ?? DEFAULT_LIMIT);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Refused(400, `limit is between 1 and ${MAX_LIMIT}`);

	const sql = `SELECT * FROM ${env.LAKE_TABLE} WHERE ${where.join(" AND ")} ORDER BY "timestamp" DESC LIMIT ${limit}`;
	const result = await run(env, sql, 1, "list-events");
	return Response.json({ rows: result.rows, columns: result.columns, limitReached: result.rows.length >= limit });
}

async function summary(env: Env, params: URLSearchParams): Promise<Response> {
	const where = timeBounds(window(params)).join(" AND ");
	const panels = {
		byType: `SELECT "type", COUNT(*) AS events FROM ${env.LAKE_TABLE} WHERE ${where} GROUP BY "type" ORDER BY events DESC LIMIT 20`,
		byHour: `SELECT date_trunc('hour', "timestamp") AS hour, COUNT(*) AS events FROM ${env.LAKE_TABLE} WHERE ${where} GROUP BY 1 ORDER BY 1 LIMIT 744`,
		total: `SELECT COUNT(*) AS events FROM ${env.LAKE_TABLE} WHERE ${where}`,
	};
	const results = await Promise.allSettled(Object.entries(panels).map(([name, sql]) => run(env, sql, 3, name)));
	const body = Object.fromEntries(
		Object.keys(panels).map((name, i) => {
			const result = results[i] as PromiseSettledResult<R2SqlResult>;
			if (result.status === "fulfilled") return [name, { rows: result.value.rows }];
			return [name, { error: result.reason instanceof Refused ? result.reason.message : "the panel failed" }];
		}),
	);
	return Response.json(body);
}

export default {
	async fetch(request, env): Promise<Response> {
		const sent = encoder.encode(request.headers.get("authorization") ?? "");
		const expected = encoder.encode(`Bearer ${env.API_TOKEN}`);
		if (!env.API_TOKEN || sent.byteLength !== expected.byteLength || !crypto.subtle.timingSafeEqual(sent, expected)) {
			return Response.json({ error: "send the API token" }, { status: 401 });
		}
		const url = new URL(request.url);
		if (request.method !== "GET") return Response.json({ error: "use GET" }, { status: 405 });
		try {
			if (url.pathname === "/events") return await listEvents(env, url.searchParams);
			if (url.pathname === "/summary") return await summary(env, url.searchParams);
			return Response.json({ error: "not found" }, { status: 404 });
		} catch (error) {
			if (error instanceof Refused) return Response.json({ error: error.message }, { status: error.status });
			throw error;
		}
	},
} satisfies ExportedHandler<Env>;
