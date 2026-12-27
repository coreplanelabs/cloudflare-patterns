import { DurableObject } from "cloudflare:workers";

interface Env {
	ROOMS: DurableObjectNamespace<Room>;
}

interface Attachment {
	name: string;
}

interface ChatMessage {
	name: string;
	text: string;
	at: number;
}

const HISTORY = 50;
const MAX_TEXT = 2000;

export class Room extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.storage.sql.exec(
			"CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)",
		);
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
	}

	async fetch(request: Request): Promise<Response> {
		const name = new URL(request.url).searchParams.get("name")?.slice(0, 32) || "anonymous";
		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({ name } satisfies Attachment);

		const history = this.ctx.storage.sql
			.exec<{ name: string; text: string; at: number }>(
				"SELECT name, text, at FROM messages ORDER BY id DESC LIMIT ?",
				HISTORY,
			)
			.toArray()
			.reverse();
		server.send(JSON.stringify({ type: "history", messages: history }));

		return new Response(null, { status: 101, webSocket: client });
	}

	async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
		if (typeof raw !== "string") return;
		const text = raw.slice(0, MAX_TEXT).trim();
		if (!text) return;

		const { name } = ws.deserializeAttachment() as Attachment;
		const message: ChatMessage = { name, text, at: Date.now() };
		this.ctx.storage.sql.exec("INSERT INTO messages (name, text, at) VALUES (?, ?, ?)", name, text, message.at);
		this.ctx.storage.sql.exec(
			"DELETE FROM messages WHERE id <= (SELECT id FROM messages ORDER BY id DESC LIMIT 1 OFFSET ?)",
			HISTORY,
		);

		const payload = JSON.stringify({ type: "message", message });
		for (const socket of this.ctx.getWebSockets()) {
			try {
				socket.send(payload);
			} catch {
				socket.close(1011, "send failed");
			}
		}
	}

	async webSocketClose(ws: WebSocket, code: number): Promise<void> {
		ws.close(code, "closing");
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const match = new URL(request.url).pathname.match(/^\/rooms\/([a-z0-9-]{1,64})$/);
		if (!match) return new Response("Not found", { status: 404 });
		if (request.headers.get("Upgrade") !== "websocket") {
			return new Response("Expected a WebSocket upgrade", { status: 426 });
		}
		return env.ROOMS.getByName(match[1]).fetch(request);
	},
} satisfies ExportedHandler<Env>;
