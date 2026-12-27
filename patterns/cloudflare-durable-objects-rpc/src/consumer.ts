import { decodingStub, RpcException } from "./errors";
import type { Ledger, LedgerService } from "./ledger";

interface Env {
	LEDGERS: DurableObjectNamespace<Ledger>;
	LEDGER: Service<LedgerService>;
}

const ACCOUNT_PATH = /^\/accounts\/([A-Za-z0-9_-]{1,64})(\/entries|\/charges)?$/;

const json = (body: unknown, status = 200) => Response.json(body, { status });

async function readBody(request: Request): Promise<Record<string, unknown>> {
	const body = await request.json().catch(() => null);
	if (typeof body !== "object" || body === null) throw new RpcException(400, "Send a JSON object.");
	return body as Record<string, unknown>;
}

async function route(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const match = ACCOUNT_PATH.exec(url.pathname);
	if (!match) return json({ error: "Not found." }, 404);
	const account = match[1] as string;
	const action = match[2];

	if (!action && request.method === "GET") {
		const { error, result } = await env.LEDGER.balance(account);
		if (error) return json({ error: error.detail }, error.status);
		return json({ account, balance: result });
	}

	if (action === "/charges" && request.method === "POST") {
		const body = await readBody(request);
		const { error, result } = await env.LEDGER.charge(account, String(body.key ?? ""), Number(body.cents));
		if (error) return json({ error: error.detail }, error.status);
		return json(result, 201);
	}

	const ledger = decodingStub(env.LEDGERS.getByName(account));

	if (action === "/entries" && request.method === "GET") {
		const after = Number(url.searchParams.get("after") ?? 0);
		const limit = Number(url.searchParams.get("limit") ?? 100);
		return json(await ledger.entries(Number.isFinite(after) ? after : 0, Number.isFinite(limit) ? limit : 100));
	}

	if (action === "/entries" && request.method === "POST") {
		const body = await readBody(request);
		return json(await ledger.post(String(body.key ?? ""), Number(body.amount)), 201);
	}

	return json({ error: "Method not allowed." }, 405);
}

export default {
	async fetch(request, env): Promise<Response> {
		try {
			return await route(request, env);
		} catch (error) {
			if (error instanceof RpcException) return json({ error: error.detail }, error.status);
			console.error("ledger request failed", { error: String(error) });
			return json({ error: "The ledger is unavailable." }, 502);
		}
	},
} satisfies ExportedHandler<Env>;
