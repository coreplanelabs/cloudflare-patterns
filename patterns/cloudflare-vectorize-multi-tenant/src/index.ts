interface Env {
	AI: Ai;
	VECTORS: Vectorize;
	API_SECRET: string;
}

const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";
const CHAT_MODEL = "@cf/meta/llama-3.1-8b-instruct";
const MAX_ID_BYTES = 64;
const PREFIX_BYTES = 17;
const MAX_DOCS = 50;
const TOP_K = 5;

function tenantPrefix(tenantId: string): string {
	let hash = 0xcbf29ce484222325n;
	for (let i = 0; i < tenantId.length; i++) {
		hash = ((hash ^ BigInt(tenantId.charCodeAt(i))) * 0x100000001b3n) & 0xffffffffffffffffn;
	}
	return hash.toString(16).padStart(16, "0");
}

const toVectorId = (tenantId: string, id: string) => `${tenantPrefix(tenantId)}:${id}`;
const fromVectorId = (id: string) => id.slice(PREFIX_BYTES);

async function embed(env: Env, texts: string[]): Promise<number[][]> {
	const result = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as { data: number[][] };
	return result.data;
}

async function addDocuments(env: Env, tenantId: string, body: unknown): Promise<Response> {
	const docs = (body as { documents?: unknown } | null)?.documents;
	if (!Array.isArray(docs) || !docs.length || docs.length > MAX_DOCS) {
		return Response.json({ error: `Send { documents: [{ id, text }] } with 1 to ${MAX_DOCS} items.` }, { status: 400 });
	}
	const encoder = new TextEncoder();
	for (const doc of docs) {
		if (typeof doc?.id !== "string" || typeof doc?.text !== "string" || !doc.id || !doc.text) {
			return Response.json({ error: "Every document needs a string id and text." }, { status: 400 });
		}
		if (encoder.encode(doc.id).length > MAX_ID_BYTES - PREFIX_BYTES) {
			return Response.json({ error: `Document ids must be at most ${MAX_ID_BYTES - PREFIX_BYTES} bytes.` }, { status: 400 });
		}
	}

	const values = await embed(env, docs.map((d: { text: string }) => d.text));
	const { mutationId } = await env.VECTORS.upsert(
		docs.map((doc: { id: string; text: string }, i) => ({
			id: toVectorId(tenantId, doc.id),
			values: values[i],
			namespace: tenantId,
			metadata: { text: doc.text.slice(0, 2000) },
		})),
	);
	return Response.json({ upserted: docs.length, mutationId }, { status: 202 });
}

async function ask(env: Env, tenantId: string, body: unknown): Promise<Response> {
	const question = (body as { question?: unknown } | null)?.question;
	if (typeof question !== "string" || !question.trim()) {
		return Response.json({ error: "Send { question }." }, { status: 400 });
	}

	const [vector] = await embed(env, [question]);
	const { matches } = await env.VECTORS.query(vector, { topK: TOP_K, namespace: tenantId, returnMetadata: "all" });
	const sources = matches.map((m) => ({ id: fromVectorId(m.id), score: m.score, text: String(m.metadata?.text ?? "") }));
	if (!sources.length) return Response.json({ answer: "There are no documents to answer from yet.", sources });

	const context = sources.map((s, i) => `[${i + 1}] ${s.text}`).join("\n\n");
	const result = (await env.AI.run(CHAT_MODEL, {
		messages: [
			{
				role: "system",
				content: "Answer the question using only the numbered documents. Cite them like [1]. If they do not contain the answer, say so.",
			},
			{ role: "user", content: `Documents:\n${context}\n\nQuestion: ${question}` },
		],
	})) as { response?: string };
	return Response.json({ answer: result.response ?? "", sources });
}

export default {
	async fetch(request, env): Promise<Response> {
		if (!env.API_SECRET || request.headers.get("authorization") !== `Bearer ${env.API_SECRET}`) {
			return Response.json({ error: "Unauthorized." }, { status: 401 });
		}
		const match = new URL(request.url).pathname.match(/^\/v1\/tenants\/([A-Za-z0-9_-]{1,64})\/(documents|ask)$/);
		if (!match || request.method !== "POST") return Response.json({ error: "Not found." }, { status: 404 });
		const [, tenantId, action] = match;
		const body = await request.json().catch(() => null);
		try {
			return action === "documents" ? await addDocuments(env, tenantId, body) : await ask(env, tenantId, body);
		} catch (error) {
			console.error("rag request failed", { tenantId, action, error: String(error) });
			return Response.json({ error: "Search is temporarily unavailable. Retry shortly." }, { status: 503 });
		}
	},
} satisfies ExportedHandler<Env>;
