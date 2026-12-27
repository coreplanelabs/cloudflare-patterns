export const QUERY_TIMEOUT_MS = 30_000;
export const MAX_RESULT_BYTES = 8 * 1024 * 1024;
export const SHED_BACKOFF_MS = 17_000;
const SHED_JITTER_MS = 5_000;
const SHED_STATUS = 422;

export type Attempts = 1 | 2 | 3;

export interface R2SqlConfig {
	accountId: string;
	bucket: string;
	token: string;
}

export interface R2SqlResult {
	columns: Array<{ name: string; type: string }>;
	rows: Array<Record<string, unknown>>;
	bytesScanned: number | null;
	elapsedMs: number;
}

export type R2SqlFailure =
	| { kind: "shed"; status: number }
	| { kind: "rejected"; status: number }
	| { kind: "not_found"; status: 404 }
	| { kind: "too_large" }
	| { kind: "unreachable"; reason: string };

export type R2SqlOutcome = { ok: true; result: R2SqlResult } | { ok: false; failure: R2SqlFailure };

interface ResponseBody {
	success?: boolean;
	errors?: Array<{ message?: string }>;
	result?: {
		schema?: Array<{ name: string; descriptor?: { type?: { name?: string } } }>;
		rows?: Array<Record<string, unknown>>;
		metrics?: { bytes_scanned?: number };
	};
}

type Body = { kind: "json"; data: ResponseBody } | { kind: "too_large" } | { kind: "unreadable" };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function readBounded(response: Response): Promise<Body> {
	if (Number(response.headers.get("content-length")) > MAX_RESULT_BYTES) {
		await response.body?.cancel().catch(() => {});
		return { kind: "too_large" };
	}
	if (!response.body) return { kind: "json", data: {} };
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > MAX_RESULT_BYTES) {
				await reader.cancel().catch(() => {});
				return { kind: "too_large" };
			}
			chunks.push(value);
		}
	} catch {
		return { kind: "unreadable" };
	}
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return { kind: "json", data: JSON.parse(new TextDecoder().decode(bytes)) as ResponseBody };
	} catch {
		return { kind: "unreadable" };
	}
}

function isShed(status: number, body: Body): boolean {
	if (status !== SHED_STATUS || body.kind === "too_large") return false;
	if (body.kind === "unreadable") return true;
	return !(body.data.errors ?? []).some((error) => error.message);
}

export class R2Sql {
	private readonly url: string;

	constructor(private readonly config: R2SqlConfig) {
		this.url = `https://api.sql.cloudflarestorage.com/api/v1/accounts/${config.accountId}/r2-sql/query/${config.bucket}`;
	}

	async query(sql: string, attempts: Attempts): Promise<R2SqlOutcome> {
		const started = Date.now();
		let last: R2SqlFailure = { kind: "shed", status: SHED_STATUS };

		for (let attempt = 1; attempt <= attempts; attempt++) {
			let response: Response;
			try {
				response = await fetch(this.url, {
					method: "POST",
					headers: { authorization: `Bearer ${this.config.token}`, "content-type": "application/json" },
					body: JSON.stringify({ query: sql }),
					signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
				});
			} catch (error) {
				return { ok: false, failure: { kind: "unreachable", reason: error instanceof Error ? error.name : "fetch failed" } };
			}

			const body = await readBounded(response);
			if (isShed(response.status, body)) {
				last = { kind: "shed", status: response.status };
				if (attempt < attempts) await sleep(SHED_BACKOFF_MS + Math.floor(Math.random() * SHED_JITTER_MS));
				continue;
			}
			if (body.kind === "too_large") return { ok: false, failure: { kind: "too_large" } };
			if (response.status === 404) return { ok: false, failure: { kind: "not_found", status: 404 } };
			if (!response.ok || body.kind !== "json" || !body.data.success) {
				return { ok: false, failure: { kind: "rejected", status: response.status } };
			}

			const result = body.data.result ?? {};
			return {
				ok: true,
				result: {
					columns: (result.schema ?? []).map((column) => ({ name: column.name, type: column.descriptor?.type?.name ?? "unknown" })),
					rows: result.rows ?? [],
					bytesScanned: result.metrics?.bytes_scanned ?? null,
					elapsedMs: Date.now() - started,
				},
			};
		}
		return { ok: false, failure: last };
	}
}
