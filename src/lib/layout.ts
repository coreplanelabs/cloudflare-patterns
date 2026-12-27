import type { Diagram } from "./schema";

export const NODE_W = 212;
export const NODE_H = 60;
const MIN_GAP = 96;
const MAX_GAP = 216;
const ROW_GAP = 36;
const PAD = 24;
const LOOP_DROP = 48;
const BAND_GAP = 72;
const MAX_COLS = 4;
export const LABEL_CHAR_W = 7.2;
const CORNER = 12;
const BEND = 28;

type Point = [number, number];

export function orthogonalPath(points: Point[], radius = CORNER): string {
	const pts = points.filter((p, i) => {
		if (i === 0 || i === points.length - 1) return true;
		const [a, b] = [points[i - 1], points[i + 1]];
		const same = p[0] === a[0] && p[1] === a[1];
		const collinear = (a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1]);
		return !same && !collinear;
	});
	let d = `M ${pts[0][0]} ${pts[0][1]}`;
	for (let i = 1; i < pts.length - 1; i++) {
		const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]];
		const inLen = Math.hypot(p[0] - a[0], p[1] - a[1]);
		const outLen = Math.hypot(b[0] - p[0], b[1] - p[1]);
		const r = Math.min(radius, inLen / 2, outLen / 2);
		const before: Point = [p[0] - ((p[0] - a[0]) / inLen) * r, p[1] - ((p[1] - a[1]) / inLen) * r];
		const after: Point = [p[0] + ((b[0] - p[0]) / outLen) * r, p[1] + ((b[1] - p[1]) / outLen) * r];
		d += ` L ${before[0]} ${before[1]} Q ${p[0]} ${p[1]} ${after[0]} ${after[1]}`;
	}
	const last = pts[pts.length - 1];
	return `${d} L ${last[0]} ${last[1]}`;
}

export interface PlacedNode {
	id: string;
	x: number;
	y: number;
	layer: number;
}

export interface PlacedEdge {
	from: string;
	to: string;
	path: string;
	labelX: number;
	labelY: number;
	back: boolean;
	route: "flow" | "wrap" | "back";
}

export interface Layout {
	width: number;
	height: number;
	nodes: Map<string, PlacedNode>;
	edges: PlacedEdge[];
}

function forwardEdges(diagram: Diagram): Set<number> {
	const out = new Map<string, number[]>();
	diagram.edges.forEach((e, i) => {
		out.set(e.from, [...(out.get(e.from) ?? []), i]);
	});
	const state = new Map<string, "open" | "done">();
	const forward = new Set<number>();
	const visit = (id: string) => {
		state.set(id, "open");
		for (const i of out.get(id) ?? []) {
			const to = diagram.edges[i].to;
			if (state.get(to) === "open") continue;
			forward.add(i);
			if (!state.has(to)) visit(to);
		}
		state.set(id, "done");
	};
	const targets = new Set(diagram.edges.map((e) => e.to));
	for (const n of diagram.nodes) if (!targets.has(n.id) && !state.has(n.id)) visit(n.id);
	for (const n of diagram.nodes) if (!state.has(n.id)) visit(n.id);
	return forward;
}

function assignLayers(diagram: Diagram, forward: Set<number>): Map<string, number> {
	const layer = new Map(diagram.nodes.map((n) => [n.id, 0]));
	for (let pass = 0; pass < diagram.nodes.length; pass++) {
		let changed = false;
		diagram.edges.forEach((e, i) => {
			if (!forward.has(i)) return;
			const next = (layer.get(e.from) ?? 0) + 1;
			if (next > (layer.get(e.to) ?? 0)) {
				layer.set(e.to, next);
				changed = true;
			}
		});
		if (!changed) break;
	}
	return layer;
}

function orderColumns(diagram: Diagram, layer: Map<string, number>, forward: Set<number>): string[][] {
	const loopsBack = new Set(
		diagram.edges
			.filter((e, i) => !forward.has(i) || (layer.get(e.to) ?? 0) <= (layer.get(e.from) ?? 0))
			.map((e) => e.from),
	);
	const columns: string[][] = [];
	for (const n of diagram.nodes) {
		const l = layer.get(n.id) ?? 0;
		(columns[l] ??= []).push(n.id);
	}
	const filled = columns.map((c) => c ?? []);
	for (let sweep = 0; sweep < 2; sweep++) {
		for (let l = 1; l < filled.length; l++) {
			const prev = new Map(filled[l - 1].map((id, i) => [id, i]));
			const weight = (id: string) => {
				const ranks = diagram.edges
					.filter((e) => e.to === id && prev.has(e.from))
					.map((e) => prev.get(e.from) as number);
				return ranks.length ? ranks.reduce((a, b) => a + b, 0) / ranks.length : Number.POSITIVE_INFINITY;
			};
			const last = (id: string) => (loopsBack.has(id) ? 1 : 0);
			filled[l] = [...filled[l]].sort((a, b) => last(a) - last(b) || weight(a) - weight(b));
		}
	}
	return filled;
}

const LANE = "__lane";

function laneId(edge: number, l: number): string {
	return `${LANE}:${edge}:${l}`;
}

export function layoutDiagram(diagram: Diagram): Layout {
	const forward = forwardEdges(diagram);
	const layer = assignLayers(diagram, forward);
	const layerCount = Math.max(0, ...layer.values()) + 1;
	const perBand = Math.ceil(layerCount / Math.ceil(layerCount / MAX_COLS));
	const band = (l: number) => Math.floor(l / perBand);
	const bands = band(layerCount - 1) + 1;

	const lanes = new Map<number, string[]>();
	const laneNodes: Diagram["nodes"] = [];
	const laneEdges: Diagram["edges"] = [];
	diagram.edges.forEach((e, i) => {
		const from = layer.get(e.from) ?? 0;
		const to = layer.get(e.to) ?? 0;
		if (!forward.has(i) || to - from < 2 || band(from) !== band(to)) {
			laneEdges.push(e);
			return;
		}
		const ids: string[] = [];
		for (let l = from + 1; l < to; l++) {
			const id = laneId(i, l);
			ids.push(id);
			layer.set(id, l);
			laneNodes.push({ id, kind: "external", label: "" });
		}
		lanes.set(i, ids);
		[e.from, ...ids, e.to].slice(1).forEach((id, k, chain) => laneEdges.push({ from: k === 0 ? e.from : chain[k - 1], to: id, async: e.async }));
	});
	const routed: Diagram = { ...diagram, nodes: [...diagram.nodes, ...laneNodes], edges: laneEdges };
	const routedForward = new Set(routed.edges.map((_, i) => i).filter((i) => {
		const e = routed.edges[i];
		return (layer.get(e.to) ?? 0) > (layer.get(e.from) ?? 0);
	}));
	const columns = orderColumns(routed, layer, routedForward);

	const longest = Math.max(0, ...diagram.edges.map((e) => e.label?.length ?? 0));
	const colGap = Math.min(MAX_GAP + BEND, Math.max(MIN_GAP, longest * LABEL_CHAR_W + 40 + BEND));

	const isBack = (i: number) => {
		const e = diagram.edges[i];
		return !forward.has(i) || (layer.get(e.to) ?? 0) <= (layer.get(e.from) ?? 0);
	};
	const bandHeights = Array.from({ length: bands }, (_, b) => {
		const tallest = Math.max(...columns.slice(b * perBand, (b + 1) * perBand).map((c) => c.length));
		const loops = diagram.edges.some((e, i) => isBack(i) && band(layer.get(e.from) ?? 0) === b);
		return { inner: tallest * NODE_H + (tallest - 1) * ROW_GAP, loops };
	});
	const bandTops: number[] = [];
	let cursor = PAD;
	for (const h of bandHeights) {
		bandTops.push(cursor);
		cursor += h.inner + (h.loops ? LOOP_DROP : 0) + BAND_GAP;
	}
	const height = cursor - BAND_GAP + PAD;

	const placed = new Map<string, PlacedNode>();
	columns.forEach((column, l) => {
		const b = band(l);
		const colH = column.length * NODE_H + (column.length - 1) * ROW_GAP;
		const top = bandTops[b] + (bandHeights[b].inner - colH) / 2;
		column.forEach((id, row) => {
			placed.set(id, {
				id,
				layer: l,
				x: PAD + (l % perBand) * (NODE_W + colGap),
				y: top + row * (NODE_H + ROW_GAP),
			});
		});
	});

	const cols = Math.min(columns.length, perBand);
	const width = PAD * 2 + cols * NODE_W + (cols - 1) * colGap;

	const incoming = new Map<string, number>();
	for (const e of diagram.edges) incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
	const edges = diagram.edges.map((e, i): PlacedEdge => {
		const a = placed.get(e.from) as PlacedNode;
		const b = placed.get(e.to) as PlacedNode;
		const lane = lanes.get(i);
		if (lane) {
			const points: Point[] = [[a.x + NODE_W, a.y + NODE_H / 2]];
			let right = a.x + NODE_W;
			let y = a.y + NODE_H / 2;
			for (const id of [...lane, e.to]) {
				const n = placed.get(id) as PlacedNode;
				const ny = n.y + NODE_H / 2;
				const mid = (right + n.x) / 2;
				if (ny !== y) points.push([mid, y], [mid, ny]);
				if (id === e.to) points.push([n.x - 6, ny]);
				else points.push([n.x + NODE_W, ny]);
				right = n.x + NODE_W;
				y = ny;
			}
			const first = placed.get(lane[0]) as PlacedNode;
			return {
				from: e.from,
				to: e.to,
				back: false,
				route: "flow",
				path: orthogonalPath(points),
				labelX: first.x + NODE_W / 2,
				labelY: first.y + NODE_H / 2,
			};
		}
		if (!isBack(i) && band(a.layer) === band(b.layer)) {
			const x1 = a.x + NODE_W;
			const y1 = a.y + NODE_H / 2;
			const x2 = b.x - 6;
			const y2 = b.y + NODE_H / 2;
			const fanIn = (incoming.get(e.to) ?? 0) > 1;
			const bend = y1 === y2 ? (x1 + x2) / 2 : fanIn ? x2 - BEND : x1 + BEND;
			return {
				from: e.from,
				to: e.to,
				back: false,
				route: "flow",
				path: orthogonalPath([
					[x1, y1],
					[bend, y1],
					[bend, y2],
					[x2, y2],
				]),
				labelX: y1 === y2 ? bend : fanIn ? (x1 + bend) / 2 : (bend + x2) / 2,
				labelY: y1 === y2 || fanIn ? y1 : y2,
			};
		}
		if (!isBack(i)) {
			const x1 = a.x + NODE_W / 2;
			const y1 = a.y + NODE_H;
			const x2 = b.x + NODE_W / 2;
			const y2 = b.y - 6;
			const midY = (y1 + y2) / 2;
			return {
				from: e.from,
				to: e.to,
				back: false,
				route: "wrap",
				path: orthogonalPath([
					[x1, y1],
					[x1, midY],
					[x2, midY],
					[x2, y2],
				]),
				labelX: (x1 + x2) / 2,
				labelY: midY,
			};
		}
		const sourceBand = band(a.layer);
		const floor = bandTops[sourceBand] + bandHeights[sourceBand].inner + LOOP_DROP - 8;
		const x1 = a.x + NODE_W / 2;
		const y1 = a.y + NODE_H;
		const x2 = b.x + NODE_W / 2;
		const y2 = b.y + NODE_H + 6;
		return {
			from: e.from,
			to: e.to,
			back: true,
			route: "back",
			path: orthogonalPath([
				[x1, y1],
				[x1, floor],
				[x2, floor],
				[x2, y2],
			]),
			labelX: (x1 + x2) / 2,
			labelY: floor,
		};
	});

	const nodes = new Map([...placed].filter(([id]) => !id.startsWith(LANE)));
	return { width, height, nodes, edges };
}
