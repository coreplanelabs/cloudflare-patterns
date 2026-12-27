interface Job {
	id: string;
	event: string;
	data: unknown;
}

interface Env {
	JOBS: Queue<Job>;
	WEBHOOK_URL: string;
}

const MAX_DELAY_SECONDS = 600;

function backoff(attempts: number): number {
	return Math.min(5 * 2 ** attempts, MAX_DELAY_SECONDS);
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (request.method !== "POST" || url.pathname !== "/jobs") {
			return new Response("Not found", { status: 404 });
		}

		const body = await request.json<{ event?: string; data?: unknown }>().catch(() => null);
		if (!body?.event) {
			return Response.json({ error: "event is required" }, { status: 400 });
		}

		const job: Job = { id: crypto.randomUUID(), event: body.event, data: body.data ?? null };
		await env.JOBS.send(job);
		return Response.json({ id: job.id }, { status: 202 });
	},

	async queue(batch, env): Promise<void> {
		for (const message of batch.messages) {
			const job = message.body;
			try {
				const response = await fetch(env.WEBHOOK_URL, {
					method: "POST",
					headers: { "content-type": "application/json", "idempotency-key": job.id },
					body: JSON.stringify({ event: job.event, data: job.data }),
				});

				if (response.ok) {
					message.ack();
				} else if (response.status === 429 || response.status >= 500) {
					message.retry({ delaySeconds: backoff(message.attempts) });
				} else {
					console.error("webhook rejected job", { id: job.id, status: response.status });
					message.ack();
				}
			} catch (error) {
				console.error("webhook unreachable", { id: job.id, attempts: message.attempts, error: String(error) });
				message.retry({ delaySeconds: backoff(message.attempts) });
			}
		}
	},
} satisfies ExportedHandler<Env, Job>;
