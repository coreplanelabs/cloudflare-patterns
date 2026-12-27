import { expect, test } from "bun:test";
import { EventBatch, type PatternsEvent } from "./events";

test("a batch sends its events once, with the place and the origin", async () => {
	const batch = new EventBatch({ country: "GB", colo: "LHR" }, () => 42, () => "evt_1");
	batch.add("mcp_tool.called", { tool: "list_services", outcome: "ok", durationMs: 3 });
	const sent: PatternsEvent[][] = [];
	await batch.send({ record: async (events) => void sent.push(events) });
	expect(sent).toEqual([
		[{ id: "evt_1", type: "mcp_tool.called", timestamp: 42, origin: "cloudflare-patterns", context: { country: "GB", colo: "LHR" }, data: { tool: "list_services", outcome: "ok", durationMs: 3 } }],
	]);
});

test("an empty batch, or no binding, sends nothing", async () => {
	let calls = 0;
	await new EventBatch({}).send({ record: async () => void calls++ });
	const batch = new EventBatch({});
	batch.add("mcp_server.initialized", {});
	await batch.send(undefined);
	expect(calls).toBe(0);
});

test("a failed send is logged, not thrown", async () => {
	const batch = new EventBatch({});
	batch.add("mcp_server.initialized", {});
	await expect(batch.send({ record: async () => Promise.reject(new Error("down")) })).resolves.toBeUndefined();
});
