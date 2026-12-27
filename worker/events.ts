import type { McpEventData, McpEventType } from "./mcp";

export interface PatternsEvent {
	id: string;
	type: McpEventType;
	timestamp: number;
	origin: "cloudflare-patterns";
	context: { country?: string; colo?: string };
	data: McpEventData;
}

export interface EventsSink {
	record(events: PatternsEvent[]): Promise<void>;
}

export interface RequestPlace {
	country?: string;
	colo?: string;
}

export function placeOf(request: Request): RequestPlace {
	const cf = (request as Request & { cf?: { country?: unknown; colo?: unknown } }).cf;
	return {
		country: typeof cf?.country === "string" ? cf.country : undefined,
		colo: typeof cf?.colo === "string" ? cf.colo : undefined,
	};
}

export class EventBatch {
	readonly events: PatternsEvent[] = [];

	constructor(
		private readonly place: RequestPlace,
		private readonly now: () => number = Date.now,
		private readonly newId: () => string = () => crypto.randomUUID(),
	) {}

	add(type: McpEventType, data: McpEventData): void {
		this.events.push({ id: this.newId(), type, timestamp: this.now(), origin: "cloudflare-patterns", context: this.place, data });
	}

	async send(sink: EventsSink | undefined): Promise<void> {
		if (!sink || this.events.length === 0) return;
		try {
			await sink.record(this.events);
		} catch (error) {
			console.error(JSON.stringify({ message: "Could not send MCP events", count: this.events.length, error: String(error) }));
		}
	}
}
