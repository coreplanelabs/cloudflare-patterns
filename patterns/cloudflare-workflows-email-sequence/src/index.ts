import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

interface Env {
	DB: D1Database;
	ONBOARDING: Workflow<Signup>;
	EMAIL_API_URL: string;
}

interface Signup {
	userId: string;
	email: string;
}

async function sendEmail(env: Env, key: string, to: string, template: string): Promise<void> {
	const response = await fetch(env.EMAIL_API_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "idempotency-key": key },
		body: JSON.stringify({ to, template }),
	});
	if (response.status >= 400 && response.status < 500 && response.status !== 429) {
		throw new NonRetryableError(`email API rejected ${template}: ${response.status}`);
	}
	if (!response.ok) throw new Error(`email API failed: ${response.status}`);
}

export class Onboarding extends WorkflowEntrypoint<Env, Signup> {
	async run(event: Readonly<WorkflowEvent<Signup>>, step: WorkflowStep): Promise<{ nudged: boolean }> {
		const { userId, email } = event.payload;
		const retries = { limit: 5, delay: "30 seconds", backoff: "exponential" } as const;

		await step.do("create user", async () => {
			await this.env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING")
				.bind(userId, email, Date.now())
				.run();
		});

		await step.do("send welcome email", { retries, timeout: "1 minute" }, () =>
			sendEmail(this.env, `${event.instanceId}:welcome`, email, "welcome"),
		);

		await step.sleep("wait three days", "3 days");

		const active = await step.do("check activity", async () => {
			const row = await this.env.DB.prepare("SELECT last_seen_at FROM users WHERE id = ?")
				.bind(userId)
				.first<{ last_seen_at: number | null }>();
			return row?.last_seen_at != null;
		});

		if (!active) {
			await step.do("send nudge email", { retries, timeout: "1 minute" }, () =>
				sendEmail(this.env, `${event.instanceId}:nudge`, email, "getting-started"),
			);
		}

		return { nudged: !active };
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "POST" && url.pathname === "/signups") {
			const body = await request.json<Partial<Signup>>().catch(() => null);
			if (!body?.userId || !body.email) {
				return Response.json({ error: "userId and email are required" }, { status: 400 });
			}
			try {
				const instance = await env.ONBOARDING.create({
					id: `signup-${body.userId}`,
					params: { userId: body.userId, email: body.email },
				});
				return Response.json({ id: instance.id }, { status: 202 });
			} catch {
				return Response.json({ id: `signup-${body.userId}`, status: "already started" }, { status: 200 });
			}
		}

		const match = url.pathname.match(/^\/signups\/([^/]+)$/);
		if (request.method === "GET" && match) {
			const instance = await env.ONBOARDING.get(`signup-${match[1]}`).catch(() => null);
			if (!instance) return new Response("Not found", { status: 404 });
			return Response.json(await instance.status());
		}

		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
