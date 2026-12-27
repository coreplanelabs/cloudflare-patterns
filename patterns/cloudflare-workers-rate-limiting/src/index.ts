import { DurableObject } from "cloudflare:workers";

interface Env {
	LIMITERS: DurableObjectNamespace<TokenBucket>;
	ORIGIN_URL: string;
}

interface Decision {
	allowed: boolean;
	remaining: number;
	retryAfterSeconds: number;
}

const CAPACITY = 60;
const REFILL_PER_SECOND = 1;

export class TokenBucket extends DurableObject<Env> {
	private tokens = CAPACITY;
	private updatedAt = 0;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			const saved = await ctx.storage.get<{ tokens: number; updatedAt: number }>("bucket");
			if (saved) {
				this.tokens = saved.tokens;
				this.updatedAt = saved.updatedAt;
			}
		});
	}

	async take(cost = 1): Promise<Decision> {
		const now = Date.now();
		const elapsed = this.updatedAt ? (now - this.updatedAt) / 1000 : 0;
		this.tokens = Math.min(CAPACITY, this.tokens + elapsed * REFILL_PER_SECOND);
		this.updatedAt = now;

		const allowed = this.tokens >= cost;
		if (allowed) this.tokens -= cost;
		this.ctx.storage.put("bucket", { tokens: this.tokens, updatedAt: now });

		return {
			allowed,
			remaining: Math.floor(this.tokens),
			retryAfterSeconds: allowed ? 0 : Math.ceil((cost - this.tokens) / REFILL_PER_SECOND),
		};
	}
}

function clientKey(request: Request): string {
	const apiKey = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
	if (apiKey) return `key:${apiKey.slice(0, 64)}`;
	return `ip:${request.headers.get("cf-connecting-ip") ?? "unknown"}`;
}

export default {
	async fetch(request, env): Promise<Response> {
		let decision: Decision;
		try {
			decision = await env.LIMITERS.getByName(clientKey(request)).take();
		} catch (error) {
			console.error("rate limiter unavailable, allowing request", { error: String(error) });
			decision = { allowed: true, remaining: -1, retryAfterSeconds: 0 };
		}

		if (!decision.allowed) {
			return Response.json(
				{ error: "rate limited" },
				{ status: 429, headers: { "retry-after": String(decision.retryAfterSeconds) } },
			);
		}

		const url = new URL(request.url);
		const upstream = new URL(url.pathname + url.search, env.ORIGIN_URL);
		const response = await fetch(new Request(upstream, request));
		const headers = new Headers(response.headers);
		if (decision.remaining >= 0) headers.set("ratelimit-remaining", String(decision.remaining));
		return new Response(response.body, { status: response.status, headers });
	},
} satisfies ExportedHandler<Env>;
