import { describe, expect, test } from "bun:test";
import { layoutDiagram, NODE_H, NODE_W } from "./layout";
import { diagramSchema, patternSchema } from "./schema";

const diagram = (nodes: string[], edges: [string, string][]) =>
	diagramSchema.parse({
		nodes: nodes.map((id) => ({ id, kind: "worker", label: id })),
		edges: edges.map(([from, to]) => ({ from, to })),
	});

describe("layoutDiagram", () => {
	test("places each node one column right of its furthest parent", () => {
		const layout = layoutDiagram(diagram(["a", "b", "c", "d"], [["a", "b"], ["b", "c"], ["a", "c"], ["c", "d"]]));
		const layers = ["a", "b", "c", "d"].map((id) => layout.nodes.get(id)?.layer);
		expect(layers).toEqual([0, 1, 2, 3]);
	});

	test("draws edges that point backwards under the nodes instead of looping forever", () => {
		const layout = layoutDiagram(diagram(["a", "b"], [["a", "b"], ["b", "a"]]));
		expect(layout.edges.map((e) => e.back)).toEqual([false, true]);
		expect(layout.height).toBeGreaterThan(NODE_H + 48);
	});

	test("keeps nodes inside the canvas without overlapping", () => {
		const layout = layoutDiagram(diagram(["a", "b", "c", "d"], [["a", "b"], ["a", "c"], ["a", "d"]]));
		const boxes = [...layout.nodes.values()];
		for (const n of boxes) {
			expect(n.x + NODE_W).toBeLessThanOrEqual(layout.width);
			expect(n.y + NODE_H).toBeLessThanOrEqual(layout.height);
		}
		const column = boxes.filter((n) => n.layer === 1).sort((p, q) => p.y - q.y);
		for (let i = 1; i < column.length; i++) expect(column[i].y).toBeGreaterThanOrEqual(column[i - 1].y + NODE_H);
	});
});

describe("patternSchema", () => {
	const base = {
		title: "A pattern title",
		description: "A description that is long enough to pass the minimum length.",
		services: ["worker"],
		authors: [{ name: "Ada", github: "ada" }],
		added: "2026-12-26",
		diagram: {
			nodes: [
				{ id: "client", kind: "client", label: "Client" },
				{ id: "api", kind: "worker", label: "API" },
			],
			edges: [{ from: "client", to: "api" }],
		},
	};

	test("accepts a valid pattern", () => {
		expect(patternSchema.safeParse(base).success).toBe(true);
	});

	test("rejects an edge to a node that does not exist", () => {
		const bad = { ...base, diagram: { ...base.diagram, edges: [{ from: "client", to: "nope" }] } };
		expect(patternSchema.safeParse(bad).success).toBe(false);
	});

	test("requires services to match the Cloudflare nodes in the diagram", () => {
		expect(patternSchema.safeParse({ ...base, services: ["worker", "kv"] }).success).toBe(false);
	});
});

describe("long chains", () => {
	test("wrap into rows of equal length once there are more than four columns", () => {
		const ids = ["a", "b", "c", "d", "e", "f"];
		const layout = layoutDiagram(diagram(ids, ids.slice(1).map((id, i) => [ids[i], id])));
		const [a, d] = [layout.nodes.get("a"), layout.nodes.get("d")];
		expect(d?.x).toBe(a?.x);
		expect(d?.y).toBeGreaterThan((a?.y ?? 0) + NODE_H);
		expect(layout.edges.every((edge) => !edge.back)).toBe(true);
	});
});

import { pinchZoom } from "./pinch-zoom";

describe("pinchZoom", () => {
	test("keeps the point under the pointer still and stays inside the bounds", () => {
		const next = pinchZoom({ x: 0, y: 0, zoom: 1 }, { x: 100, y: 50 }, { deltaY: -50, deltaMode: 0 }, { min: 0.3, max: 2 });
		expect(next.zoom).toBeGreaterThan(1);
		expect((100 - next.x) / next.zoom).toBeCloseTo(100);
		expect((50 - next.y) / next.zoom).toBeCloseTo(50);
		const clamped = pinchZoom({ x: 0, y: 0, zoom: 1.9 }, { x: 0, y: 0 }, { deltaY: -5000, deltaMode: 0 }, { min: 0.3, max: 2 });
		expect(clamped.zoom).toBe(2);
	});
});

import { failureModes } from "./failures";

describe("failureModes", () => {
	test("reads the bold lead of each paragraph in the failure section only", () => {
		const body = "## How it works\n\n**Not this.** x\n\n## How it breaks in production\n\n**One.** a\n\n**Two.** b\n\n## Deploy\n\n**Nor this.**";
		expect(failureModes(body)).toEqual(["One.", "Two."]);
	});
});

describe("arrows that skip a column", () => {
	test("never cross a box they do not start or end at", () => {
		const diagram = {
			nodes: [
				{ id: "admin", kind: "client", label: "Dashboard" },
				{ id: "visitor", kind: "client", label: "Visitor" },
				{ id: "dns", kind: "external", label: "DNS" },
				{ id: "worker", kind: "worker", label: "Worker" },
				{ id: "db", kind: "d1", label: "DB" },
			],
			edges: [
				{ from: "admin", to: "worker", label: "POST" },
				{ from: "visitor", to: "dns", label: "host" },
				{ from: "dns", to: "worker", label: "CNAME" },
				{ from: "worker", to: "db", label: "read" },
			],
		} as Parameters<typeof layoutDiagram>[0];
		const layout = layoutDiagram(diagram);
		expect([...layout.nodes.keys()].sort()).toEqual(["admin", "db", "dns", "visitor", "worker"]);
		const dns = layout.nodes.get("dns");
		const long = layout.edges.find((e) => e.from === "admin");
		if (!dns || !long) throw new Error("missing");
		const inside = (x: number, y: number) => x > dns.x && x < dns.x + NODE_W && y > dns.y && y < dns.y + NODE_H;
		const numbers = (long.path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
		const points: [number, number][] = [];
		for (let k = 0; k + 1 < numbers.length; k += 2) points.push([numbers[k], numbers[k + 1]]);
		for (let k = 0; k + 1 < points.length; k++) {
			for (let t = 0; t <= 1; t += 0.1) {
				const [x1, y1] = points[k];
				const [x2, y2] = points[k + 1];
				expect(inside(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)).toBe(false);
			}
		}
		expect(inside(long.labelX, long.labelY)).toBe(false);
	});
});
