import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { asResult, decodingStub, encodingErrors, RpcException, type RpcResult } from "./errors";

export interface HostEnv {
	LEDGERS: DurableObjectNamespace<Ledger>;
}

export interface Entry {
	seq: number;
	key: string;
	amount: number;
	balance: number;
	at: string;
}

export interface EntryPage {
	entries: Entry[];
	next: number | null;
}

const MAX_PAGE = 500;
const MAX_AMOUNT = 1_000_000_000_000;

type EntryRow = { seq: number; key: string; amount: number; balance: number; at: number };

const toEntry = (row: EntryRow): Entry => ({ ...row, at: new Date(row.at).toISOString() });

export class Ledger extends DurableObject<HostEnv> {
	constructor(ctx: DurableObjectState, env: HostEnv) {
		super(ctx, env);
		ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS entries (
			seq INTEGER PRIMARY KEY AUTOINCREMENT,
			key TEXT NOT NULL UNIQUE,
			amount INTEGER NOT NULL,
			balance INTEGER NOT NULL,
			at INTEGER NOT NULL
		)`);
	}

	async post(key: string, amount: number): Promise<Entry> {
		return encodingErrors(() => {
			if (!key || key.length > 128) throw new RpcException(400, "key must be 1 to 128 characters.");
			if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > MAX_AMOUNT) {
				throw new RpcException(400, "amount must be a non-zero whole number of cents.");
			}
			const existing = this.ctx.storage.sql.exec<EntryRow>("SELECT * FROM entries WHERE key = ?", key).toArray()[0];
			if (existing) {
				if (existing.amount !== amount) throw new RpcException(409, `Key ${key} was already used for a different amount.`);
				return toEntry(existing);
			}
			const balance = this.currentBalance() + amount;
			if (balance < 0) throw new RpcException(409, "Insufficient funds.");
			const row = this.ctx.storage.sql
				.exec<EntryRow>(
					"INSERT INTO entries (key, amount, balance, at) VALUES (?, ?, ?, ?) RETURNING *",
					key,
					amount,
					balance,
					Date.now(),
				)
				.one();
			return toEntry(row);
		});
	}

	async balance(): Promise<number> {
		return encodingErrors(() => this.currentBalance());
	}

	async entries(after = 0, limit = 100): Promise<EntryPage> {
		return encodingErrors(() => {
			const size = Math.min(Math.max(1, Math.floor(limit)), MAX_PAGE);
			const rows = this.ctx.storage.sql
				.exec<EntryRow>("SELECT * FROM entries WHERE seq > ? ORDER BY seq LIMIT ?", after, size + 1)
				.toArray();
			const page = rows.slice(0, size).map(toEntry);
			return { entries: page, next: rows.length > size ? (page.at(-1)?.seq ?? null) : null };
		});
	}

	private currentBalance(): number {
		const row = this.ctx.storage.sql.exec<{ balance: number }>("SELECT balance FROM entries ORDER BY seq DESC LIMIT 1").toArray()[0];
		return row?.balance ?? 0;
	}
}

export class LedgerService extends WorkerEntrypoint<HostEnv> {
	async balance(account: string): Promise<RpcResult<number>> {
		return asResult(() => this.ledger(account).balance());
	}

	async charge(account: string, key: string, cents: number): Promise<RpcResult<Entry>> {
		if (!Number.isSafeInteger(cents) || cents <= 0) {
			return { error: { status: 400, detail: "cents must be a positive whole number." } };
		}
		return asResult(() => this.ledger(account).post(key, -cents));
	}

	private ledger(account: string) {
		return decodingStub(this.env.LEDGERS.getByName(account));
	}
}
