import { NonRetryableError } from "cloudflare:workflows";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

interface Env {
	APPROVALS: Workflow<ApprovalParams>;
	NOTIFY_URL: string;
	APPLY_URL: string;
	PUBLIC_URL: string;
	APPROVER_TOKEN: string;
}

interface ApprovalParams {
	action: string;
	details: Record<string, string | number | boolean>;
	requestedBy: string;
}

interface Decision {
	approved: boolean;
	by: string;
	comment?: string;
}

const DECISION_EVENT = "decision";
const REMINDERS = 3;
const ENGINE_TIMEOUT_MS = 10_000;

function withEngineTimeout<T>(promise: Promise<T>): Promise<T> {
	return Promise.race([
		promise,
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error("engine timeout")), ENGINE_TIMEOUT_MS)),
	]);
}

async function post(url: string, body: unknown, idempotencyKey: string): Promise<void> {
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(15_000),
	});
	if (response.status >= 400 && response.status < 500 && response.status !== 429) {
		throw new NonRetryableError(`${url} answered ${response.status}`);
	}
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
}

export class Approval extends WorkflowEntrypoint<Env, ApprovalParams> {
	async run(event: WorkflowEvent<ApprovalParams>, step: WorkflowStep) {
		const { action, details, requestedBy } = event.payload;
		const id = event.instanceId;
		const retries = { retries: { limit: 5, delay: "10 seconds" as const, backoff: "exponential" as const } };

		const plan = await step.do("prepare", async () => ({
			summary: `${requestedBy} wants to ${action}: ${JSON.stringify(details)}`,
			decideUrl: `${this.env.PUBLIC_URL}/requests/${id}/decision`,
		}));

		let decision: Decision | null = null;
		for (let round = 0; round <= REMINDERS && !decision; round++) {
			await step.do(round === 0 ? "notify" : `remind-${round}`, retries, async () => {
				await post(this.env.NOTIFY_URL, { requestId: id, reminder: round > 0, ...plan }, `${id}-notify-${round}`);
			});
			try {
				const received = await step.waitForEvent<Decision>(`wait-${round}`, { type: DECISION_EVENT, timeout: "8 hours" });
				decision = received.payload;
			} catch {
				decision = null;
			}
		}

		if (!decision) {
			await step.do("expire", retries, async () => {
				await post(this.env.NOTIFY_URL, { requestId: id, expired: true, summary: plan.summary }, `${id}-expired`);
			});
			return { outcome: "expired" };
		}

		const approval = decision;
		if (!approval.approved) return { outcome: "rejected", by: approval.by, comment: approval.comment ?? null };

		await step.do("apply", retries, async () => {
			await post(this.env.APPLY_URL, { requestId: id, action, details, approvedBy: approval.by }, `${id}-apply`);
		});
		return { outcome: "applied", by: approval.by };
	}
}

function isFinished(error: unknown): boolean {
	const message = String(error);
	return message.includes("instance.in_finite_state") || message.includes("instance.not_found");
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		const match = url.pathname.match(/^\/requests(?:\/([A-Za-z0-9-]{1,64}))?(\/decision)?$/);
		if (!match) return Response.json({ error: "Not found." }, { status: 404 });
		const [, id, decide] = match;

		try {
			if (!id && request.method === "POST") {
				const body = (await request.json().catch(() => null)) as Partial<ApprovalParams> | null;
				if (typeof body?.action !== "string" || typeof body.requestedBy !== "string") {
					return Response.json({ error: "Send { action, requestedBy, details? }." }, { status: 400 });
				}
				const instance = await withEngineTimeout(
					env.APPROVALS.create({ params: { action: body.action, requestedBy: body.requestedBy, details: body.details ?? {} } }),
				);
				return Response.json({ id: instance.id }, { status: 201 });
			}

			if (id && !decide && request.method === "GET") {
				const instance = await withEngineTimeout(env.APPROVALS.get(id));
				return Response.json(await withEngineTimeout(instance.status()));
			}

			if (id && decide && request.method === "POST") {
				if (!env.APPROVER_TOKEN || request.headers.get("authorization") !== `Bearer ${env.APPROVER_TOKEN}`) {
					return Response.json({ error: "Unauthorized." }, { status: 401 });
				}
				const body = (await request.json().catch(() => null)) as Partial<Decision> | null;
				if (typeof body?.approved !== "boolean" || typeof body.by !== "string") {
					return Response.json({ error: "Send { approved, by, comment? }." }, { status: 400 });
				}
				const decision: Decision = { approved: body.approved, by: body.by, comment: body.comment };
				const instance = await withEngineTimeout(env.APPROVALS.get(id));
				await withEngineTimeout(instance.sendEvent({ type: DECISION_EVENT, payload: decision }));
				return Response.json({ id, recorded: decision }, { status: 202 });
			}
		} catch (error) {
			if (isFinished(error)) return Response.json({ error: "This request has already finished or does not exist." }, { status: 409 });
			console.error("workflow engine call failed", { id, error: String(error) });
			return Response.json(
				{ error: "The decision may not have been recorded. Check the request status, then retry." },
				{ status: 503, headers: { "retry-after": "5" } },
			);
		}

		return Response.json({ error: "Method not allowed." }, { status: 405 });
	},
} satisfies ExportedHandler<Env>;
