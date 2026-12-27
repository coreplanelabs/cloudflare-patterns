interface Env {
	AI: Ai;
	DB: D1Database;
	AI_GATEWAY_ID: string;
	INGEST_TOKEN: string;
}

interface Point {
	hour: number;
	value: number;
}

interface Band {
	p10: number[];
	p50: number[];
	p90: number[];
}

const CLAIRIC = "@cf/cloudflare/clairic";
const HOUR = 3600;
const HORIZON = 24;
const MAX_HISTORY = 1024;
const MIN_HISTORY = 48;
const BOUND_SPANS = 10;
const FLOOR = 0;
const TIMEOUT_MS = 15_000;
const MAX_METRICS = 50;
const METRIC = /^[a-z0-9_.:-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function iso(hour: number): string {
	return new Date(hour * 1000).toISOString().slice(0, 16) + "Z";
}

function contiguous(newestFirst: Point[]): Point[] {
	const run: Point[] = [];
	for (const point of newestFirst) {
		if (run.length > 0 && run[run.length - 1].hour - point.hour !== HOUR) break;
		run.push(point);
	}
	return run.reverse();
}

function bounds(values: number[]): { min: number; max: number } {
	const lo = Math.min(...values);
	const hi = Math.max(...values);
	const span = Math.max(hi - lo, Math.abs(hi) * 0.1, Math.abs(lo) * 0.1, 1);
	return { min: Math.max(FLOOR, lo - BOUND_SPANS * span), max: hi + BOUND_SPANS * span };
}

function clairicRequest(metric: string, history: Point[], now: number) {
	const start = history[history.length - 1].hour + HOUR;
	const values = history.map((point) => point.value);
	return {
		model: "clairic",
		state: [
			`Current time: ${iso(now)}`,
			`Series ${metric}, one observation every ${HOUR} seconds, oldest first:`,
			values.join(", "),
			`Forecast: the next ${HORIZON} observations, from ${iso(start)} to ${iso(start + (HORIZON - 1) * HOUR)}.`,
		].join("\n"),
		fields: {
			forecast: { type: "forecast", horizon: HORIZON, interval: "hour", ...bounds(values) },
		},
	};
}

function parseForecast(raw: unknown): Band {
	if (!isRecord(raw) || raw.truncated !== false || !isRecord(raw.answers) || !isRecord(raw.answers.forecast)) {
		throw new Error("Clairic response is invalid");
	}
	const steps = raw.answers.forecast.steps;
	if (!Array.isArray(steps) || steps.length !== HORIZON) throw new Error("Clairic returned the wrong number of steps");
	const band: Band = { p10: [], p50: [], p90: [] };
	for (const step of steps) {
		if (!isRecord(step) || !isFiniteNumber(step.p10) || !isFiniteNumber(step.median) || !isFiniteNumber(step.p90)) {
			throw new Error("Clairic step is invalid");
		}
		const [p10, p50, p90] = [step.p10, step.median, step.p90].sort((a, b) => a - b);
		band.p10.push(p10);
		band.p50.push(p50);
		band.p90.push(p90);
	}
	return band;
}

async function checkLatest(env: Env, metric: string, latest: Point): Promise<void> {
	const previous = await env.DB.prepare("SELECT start_hour, p10, p90 FROM forecasts WHERE metric = ?")
		.bind(metric)
		.first<{ start_hour: number; p10: string; p90: string }>();
	if (!previous) return;
	const index = (latest.hour - previous.start_hour) / HOUR;
	const p10 = (JSON.parse(previous.p10) as number[])[index];
	const p90 = (JSON.parse(previous.p90) as number[])[index];
	if (p10 === undefined || p90 === undefined || (latest.value >= p10 && latest.value <= p90)) return;
	console.warn("metric left its forecast band", { metric, hour: iso(latest.hour), value: latest.value, p10, p90 });
	await env.DB.prepare("INSERT OR IGNORE INTO breaches (metric, hour, value, p10, p90) VALUES (?, ?, ?, ?, ?)")
		.bind(metric, latest.hour, latest.value, p10, p90)
		.run();
}

async function forecastMetric(env: Env, metric: string, now: number): Promise<void> {
	const { results } = await env.DB.prepare("SELECT hour, value FROM observations WHERE metric = ? ORDER BY hour DESC LIMIT ?")
		.bind(metric, MAX_HISTORY)
		.all<Point>();
	const history = contiguous(results);
	const latest = history.at(-1);
	if (!latest || now - latest.hour > 2 * HOUR) return;

	await checkLatest(env, metric, latest);
	if (history.length < MIN_HISTORY) return;

	const raw = await env.AI.run(CLAIRIC, clairicRequest(metric, history, now), {
		gateway: { id: env.AI_GATEWAY_ID, requestTimeoutMs: TIMEOUT_MS },
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	const band = parseForecast(raw);
	await env.DB.prepare(
		`INSERT INTO forecasts (metric, start_hour, p10, p50, p90, created_at) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT (metric) DO UPDATE SET start_hour = excluded.start_hour, p10 = excluded.p10, p50 = excluded.p50, p90 = excluded.p90, created_at = excluded.created_at`,
	)
		.bind(metric, latest.hour + HOUR, JSON.stringify(band.p10), JSON.stringify(band.p50), JSON.stringify(band.p90), now)
		.run();
}

async function ingest(request: Request, env: Env): Promise<Response> {
	if (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`) {
		return Response.json({ error: "unauthorised" }, { status: 401 });
	}
	const body: unknown = await request.json().catch(() => null);
	const points = isRecord(body) && Array.isArray(body.points) ? body.points : null;
	if (!isRecord(body) || typeof body.metric !== "string" || !METRIC.test(body.metric) || !points || points.length === 0 || points.length > 1000) {
		return Response.json({ error: "send { metric, points: [{ hour, value }] } with 1 to 1000 points" }, { status: 400 });
	}
	const rows: Point[] = [];
	for (const point of points) {
		const hour = isRecord(point) && typeof point.hour === "string" ? Date.parse(point.hour) / 1000 : Number.NaN;
		if (!isRecord(point) || !Number.isInteger(hour) || hour % HOUR !== 0 || !isFiniteNumber(point.value) || point.value < FLOOR) {
			return Response.json({ error: "each point needs an ISO hour on the hour and a value of at least 0" }, { status: 400 });
		}
		rows.push({ hour, value: point.value });
	}
	const metric = body.metric;
	const insert = env.DB.prepare(
		"INSERT INTO observations (metric, hour, value) VALUES (?, ?, ?) ON CONFLICT (metric, hour) DO UPDATE SET value = excluded.value",
	);
	await env.DB.batch(rows.map((row) => insert.bind(metric, row.hour, row.value)));
	return Response.json({ stored: rows.length }, { status: 202 });
}

async function readForecast(url: URL, env: Env): Promise<Response> {
	const metric = url.searchParams.get("metric") ?? "";
	if (!METRIC.test(metric)) return Response.json({ error: "pass ?metric=<name>" }, { status: 400 });
	const row = await env.DB.prepare("SELECT start_hour, p10, p50, p90, created_at FROM forecasts WHERE metric = ?")
		.bind(metric)
		.first<{ start_hour: number; p10: string; p50: string; p90: string; created_at: number }>();
	if (!row) return Response.json({ error: "no forecast for this metric yet" }, { status: 404 });
	const { results: breaches } = await env.DB.prepare(
		"SELECT hour, value, p10, p90 FROM breaches WHERE metric = ? ORDER BY hour DESC LIMIT 20",
	)
		.bind(metric)
		.all<{ hour: number; value: number; p10: number; p90: number }>();
	const [p10, p50, p90] = [row.p10, row.p50, row.p90].map((column) => JSON.parse(column) as number[]);
	return Response.json({
		metric,
		madeAt: iso(row.created_at),
		hours: p50.map((median, i) => ({ hour: iso(row.start_hour + i * HOUR), p10: p10[i], p50: median, p90: p90[i] })),
		breaches: breaches.map((breach) => ({ ...breach, hour: iso(breach.hour) })),
	});
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/observations" && request.method === "POST") return ingest(request, env);
		if (url.pathname === "/forecast" && request.method === "GET") return readForecast(url, env);
		return Response.json({ error: "not found" }, { status: 404 });
	},

	async scheduled(controller, env): Promise<void> {
		const now = Math.floor(controller.scheduledTime / 1000);
		const { results } = await env.DB.prepare("SELECT DISTINCT metric FROM observations ORDER BY metric LIMIT ?")
			.bind(MAX_METRICS)
			.all<{ metric: string }>();
		const outcomes = await Promise.allSettled(results.map(({ metric }) => forecastMetric(env, metric, now)));
		outcomes.forEach((outcome, i) => {
			if (outcome.status === "rejected") {
				console.error("forecast failed, keeping the previous one", { metric: results[i].metric, error: String(outcome.reason) });
			}
		});
	},
} satisfies ExportedHandler<Env>;
