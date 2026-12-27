import type { Pipeline } from "cloudflare:pipelines";

export const SCHEMA_VERSION = 1;

const MAX_SEND_BYTES = 4 * 1024 * 1024;
const MAX_ROW_BYTES = 16 * 1024;
const MAX_ATTRIBUTES = 64;
const MAX_VALUE_CHARS = 1024;
const MAX_PAST_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;
const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const TENANT = /^[A-Za-z0-9_.:-]{1,128}$/;
const ID = /^[A-Za-z0-9_.:-]{8,128}$/;

export type LakeRow = {
	id: string;
	timestamp: string;
	version: number;
	type: string;
	tenantId: string;
	source: string | null;
	status: string | null;
	durationMs: number | null;
	attrNames: string[];
	attrValues: string[];
	numNames: string[];
	numValues: number[];
};

export type Checked = { row: LakeRow } | { error: string };

const encoder = new TextEncoder();
const rowBytes = (row: LakeRow) => encoder.encode(JSON.stringify(row)).byteLength + 1;
const shortText = (value: unknown, max: number) => (typeof value === "string" && value ? value.slice(0, max) : null);

function eventTime(value: unknown, now: number): number | null {
	if (value === undefined || value === null) return now;
	const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
	if (!Number.isFinite(ms) || ms < now - MAX_PAST_MS || ms > now + MAX_FUTURE_MS) return null;
	return ms;
}

function attributes(value: unknown): Pick<LakeRow, "attrNames" | "attrValues" | "numNames" | "numValues"> {
	const out = { attrNames: [] as string[], attrValues: [] as string[], numNames: [] as string[], numValues: [] as number[] };
	if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
	for (const [name, raw] of Object.entries(value).slice(0, MAX_ATTRIBUTES)) {
		if (!NAME.test(name) || raw === undefined || raw === null) continue;
		if (typeof raw === "number" && Number.isFinite(raw)) {
			out.numNames.push(name);
			out.numValues.push(raw);
			continue;
		}
		const text = typeof raw === "string" ? raw : JSON.stringify(raw);
		out.attrNames.push(name);
		out.attrValues.push(text.slice(0, MAX_VALUE_CHARS));
	}
	return out;
}

export function toRow(input: unknown, now: number): Checked {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return { error: "an event is a JSON object" };
	const event = input as Record<string, unknown>;
	if (typeof event.type !== "string" || !NAME.test(event.type)) return { error: "type is 1 to 64 letters, digits or . _ : -" };
	if (typeof event.tenantId !== "string" || !TENANT.test(event.tenantId)) return { error: "tenantId is 1 to 128 letters, digits or . _ : -" };
	if (event.id !== undefined && (typeof event.id !== "string" || !ID.test(event.id))) return { error: "id is 8 to 128 letters, digits or . _ : -" };
	const at = eventTime(event.timestamp, now);
	if (at === null) return { error: "timestamp is epoch milliseconds or ISO 8601, within the last 7 days" };
	const durationMs = typeof event.durationMs === "number" && Number.isFinite(event.durationMs) ? event.durationMs : null;
	const row: LakeRow = {
		id: typeof event.id === "string" ? event.id : crypto.randomUUID(),
		timestamp: new Date(at).toISOString(),
		version: SCHEMA_VERSION,
		type: event.type,
		tenantId: event.tenantId,
		source: shortText(event.source, 128),
		status: shortText(event.status, 64),
		durationMs,
		...attributes(event.attributes),
	};
	if (rowBytes(row) > MAX_ROW_BYTES) return { error: "the event is larger than 16 KB once stored; send fewer or shorter attributes" };
	return { row };
}

export class LakeSendFailed extends Error {
	constructor(
		readonly sent: number,
		readonly unsent: number,
		cause: unknown,
	) {
		super(`the stream refused ${unsent} rows after ${sent} were sent`, { cause });
	}
}

export class LakeWriter {
	private rows: LakeRow[] = [];

	constructor(private readonly stream: Pipeline<LakeRow>) {}

	add(row: LakeRow): void {
		this.rows.push(row);
	}

	get pending(): number {
		return this.rows.length;
	}

	async flush(): Promise<number> {
		const rows = this.rows;
		this.rows = [];
		let sent = 0;
		for (const chunk of chunks(rows)) {
			try {
				await this.stream.send(chunk);
			} catch (error) {
				throw new LakeSendFailed(sent, rows.length - sent, error);
			}
			sent += chunk.length;
		}
		return sent;
	}
}

function chunks(rows: LakeRow[]): LakeRow[][] {
	const out: LakeRow[][] = [];
	let current: LakeRow[] = [];
	let size = 0;
	for (const row of rows) {
		const bytes = rowBytes(row);
		if (current.length && size + bytes > MAX_SEND_BYTES) {
			out.push(current);
			current = [];
			size = 0;
		}
		current.push(row);
		size += bytes;
	}
	if (current.length) out.push(current);
	return out;
}
