interface Env {
	AI: Ai;
	AI_GATEWAY_ID: string;
	CLEF_TIMEOUT_MS: string;
}

type Route = "escalate" | "queue" | "dismiss";

interface Ticket {
	id: string;
	subject: string;
	body: string;
	plan: string;
}

interface Decision {
	ticketId: string;
	route: Route;
	decidedBy: "clef" | "low_confidence" | "fallback";
	model: string | null;
	confidence: number | null;
	probabilities: Record<string, number> | null;
}

const CLEF_FLASH = "@cf/cloudflare/clef-flash";
const CLEF_2 = "@cf/cloudflare/clef-2";
type ClefModel = typeof CLEF_FLASH | typeof CLEF_2;

const SELECTOR: Record<ClefModel, string> = { [CLEF_FLASH]: "clef-flash", [CLEF_2]: "clef-2" };
const LARGER: Partial<Record<ClefModel, ClefModel>> = { [CLEF_FLASH]: CLEF_2 };

const ACCEPT_AT = 0.7;
const MAX_SUBJECT = 300;
const MAX_BODY = 20_000;
const OVERFLOW = /Request requires (\d+) tokens; the maximum is (\d+)/;

const CRITERIA: Record<Route, string> = {
	escalate: "The customer cannot use the product or is losing data or money now: an outage, a failed payment run, a security problem.",
	queue: "A real request that a person must answer, but nothing is broken right now: a question, a bug with a workaround, a billing change.",
	dismiss: "Nothing for support to do: spam, an auto-reply, a thank-you, or a duplicate of a message already answered.",
};

const ROUTES = Object.keys(CRITERIA) as Route[];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProbability(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function parseTicket(value: unknown): Ticket | null {
	if (!isRecord(value)) return null;
	const { id, subject, body, plan } = value;
	if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) return null;
	if (typeof subject !== "string" || subject.trim() === "" || subject.length > MAX_SUBJECT) return null;
	if (typeof body !== "string" || body.trim() === "" || body.length > MAX_BODY) return null;
	if (plan !== undefined && (typeof plan !== "string" || plan.length > 40)) return null;
	return { id, subject: subject.trim(), body: body.trim(), plan: plan ?? "unknown" };
}

function timeoutMs(env: Env): number {
	const value = Number(env.CLEF_TIMEOUT_MS);
	if (!Number.isSafeInteger(value) || value < 1 || value > 30_000) {
		throw new Error("CLEF_TIMEOUT_MS must be an integer from 1 to 30000");
	}
	return value;
}

function readAnswer(raw: unknown, model: ClefModel) {
	const result = isRecord(raw) && raw.state === "Completed" ? raw.result : raw;
	if (!isRecord(result) || result.model !== SELECTOR[model] || !isRecord(result.answers)) {
		throw new Error("Clef response is invalid");
	}
	const answer = result.answers.route;
	if (!isRecord(answer) || answer.type !== "choice" || !ROUTES.includes(answer.choice as Route)) {
		throw new Error("Clef answer is not one of the routes");
	}
	if (!isProbability(answer.confidence)) throw new Error("Clef confidence is invalid");
	if (!isRecord(answer.probabilities)) throw new Error("Clef probabilities are missing");
	const probabilities: Record<string, number> = {};
	for (const route of ROUTES) {
		const probability = answer.probabilities[route];
		if (!isProbability(probability)) throw new Error(`Clef probability for ${route} is invalid`);
		probabilities[route] = probability;
	}
	return { route: answer.choice as Route, confidence: answer.confidence, probabilities };
}

function overflowed(error: unknown): boolean {
	const match = OVERFLOW.exec(error instanceof Error ? error.message : String(error));
	return match !== null && Number(match[1]) > Number(match[2]);
}

async function askClef(env: Env, ticket: Ticket, model: ClefModel, timeout: number) {
	const request = {
		model: SELECTOR[model],
		state: `Subject: ${ticket.subject}\nCustomer plan: ${ticket.plan}\n\n${ticket.body}`,
		questions: {
			route: {
				type: "choice",
				instructions: "You triage a support ticket for a software company. Where should this ticket go?",
				criteria: CRITERIA,
			},
		},
	};
	try {
		const raw = await env.AI.run(model, request, {
			gateway: { id: env.AI_GATEWAY_ID, requestTimeoutMs: timeout, retries: { maxAttempts: 1 } },
			signal: AbortSignal.timeout(timeout),
		});
		return { model, ...readAnswer(raw, model) };
	} catch (error) {
		const larger = LARGER[model];
		if (larger && overflowed(error)) return askClef(env, ticket, larger, timeout);
		throw error;
	}
}

async function triage(env: Env, ticket: Ticket): Promise<Decision> {
	const fallback: Decision = { ticketId: ticket.id, route: "queue", decidedBy: "fallback", model: null, confidence: null, probabilities: null };
	try {
		const answer = await askClef(env, ticket, CLEF_FLASH, timeoutMs(env));
		const decision: Decision = { ticketId: ticket.id, decidedBy: "clef", ...answer };
		if (answer.confidence < ACCEPT_AT) return { ...decision, route: "queue", decidedBy: "low_confidence" };
		return decision;
	} catch (error) {
		console.error("clef triage failed, queueing for a person", { ticketId: ticket.id, error: String(error) });
		return fallback;
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/triage") return Response.json({ error: "not found" }, { status: 404 });
		if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405, headers: { allow: "POST" } });

		const ticket = parseTicket(await request.json().catch(() => null));
		if (!ticket) {
			return Response.json(
				{ error: `send JSON with id, subject (up to ${MAX_SUBJECT} chars), body (up to ${MAX_BODY} chars) and an optional plan` },
				{ status: 400 },
			);
		}

		const decision = await triage(env, ticket);
		console.log("ticket triaged", decision);
		return Response.json(decision);
	},
} satisfies ExportedHandler<Env>;
