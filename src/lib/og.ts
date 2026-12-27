import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { layoutDiagram, NODE_H, NODE_W } from "./layout";
import { OG_HEIGHT, OG_WIDTH } from "./og-path";
import type { Diagram } from "./schema";
import { type Service, SERVICES, type ServiceId } from "./services";

const C = {
	bg: "#f7f5f0",
	card: "#fcfbf8",
	ink: "#1f1d1a",
	ink2: "#4a463f",
	ink3: "#6b665d",
	line: "#e2ddd3",
	lineStrong: "#d3cdc1",
	edge: "#9c968b",
};

const PAD_X = 72;
const PAD_Y = 60;

type Node = { type: string; props: Record<string, unknown> };
type Child = Node | string | null | false;

function h(type: string, style: Record<string, unknown>, ...children: Child[]): Node {
	const kids = children.filter((c): c is Node | string => c !== null && c !== false);
	return { type, props: { style: { display: "flex", ...style }, children: kids.length === 1 ? kids[0] : kids } };
}

function img(src: string, size: number, style: Record<string, unknown> = {}): Node {
	return { type: "img", props: { src, width: size, height: size, style: { width: size, height: size, ...style } } };
}

const root = process.cwd();
const font = (file: string) => readFileSync(join(root, "og-fonts", file));
let fonts: { name: string; data: Buffer; weight: 400 | 500 | 600; style: "normal" }[] | undefined;
function loadFonts() {
	fonts ??= [
		{ name: "Instrument Sans", data: font("instrument-sans-400.ttf"), weight: 400, style: "normal" },
		{ name: "Instrument Sans", data: font("instrument-sans-500.ttf"), weight: 500, style: "normal" },
		{ name: "Instrument Sans", data: font("instrument-sans-600.ttf"), weight: 600, style: "normal" },
		{ name: "JetBrains Mono", data: font("jetbrains-mono-400.ttf"), weight: 400, style: "normal" },
	];
	return fonts;
}

const svgUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const logoCache = new Map<string, string>();

function serviceImage(id: ServiceId): string {
	const cached = logoCache.get(id);
	if (cached) return cached;
	const service: Service = SERVICES[id];
	const uri = service.logo
		? svgUri(readFileSync(join(root, "public", service.logo), "utf8"))
		: svgUri(
				service.icon
					.replace(/\s*class="[^"]*"/, "")
					.replace(/stroke="currentColor"/, `stroke="${C.ink3}"`)
					.replace(/stroke-width="2"/, 'stroke-width="1.5"'),
			);
	logoCache.set(id, uri);
	return uri;
}

function brand(): Node {
	return h(
		"div",
		{ justifyContent: "space-between", alignItems: "center", width: "100%" },
		h("div", { fontSize: 26, fontWeight: 600, color: C.ink, letterSpacing: -0.4 }, "Cloudflare Patterns"),
		h("div", { fontSize: 22, color: C.ink3 }, "cloudflarepatterns.com"),
	);
}

function frame(...children: Child[]): Node {
	return h(
		"div",
		{
			width: OG_WIDTH,
			height: OG_HEIGHT,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: C.bg,
			fontFamily: "Instrument Sans",
			color: C.ink,
		},
		h("div", { width: OG_WIDTH - PAD_X * 2, height: OG_HEIGHT - PAD_Y * 2, flexDirection: "column" }, ...children),
	);
}

function logoRow(services: ServiceId[], size: number): Node {
	return h("div", { gap: 18, alignItems: "center", flexWrap: "wrap" }, ...services.map((s) => img(serviceImage(s), size)));
}

const TEXT_ROOM = NODE_W - 54 - 10;
const fit = (text: string, size: number, charWidth: number) => Math.min(size, Math.floor((TEXT_ROOM / (text.length * charWidth)) * 10) / 10);

function diagramView(diagram: Diagram, maxW: number, maxH: number): Node {
	const layout = layoutDiagram({ ...diagram, edges: diagram.edges.map(({ label: _label, ...e }) => e) });
	const s = Math.min(maxW / layout.width, maxH / layout.height, 1.25);
	const w = Math.round(layout.width * s);
	const hgt = Math.round(layout.height * s);
	const async = new Set(diagram.edges.flatMap((e, i) => (e.async ? [i] : [])));
	const edges = layout.edges
		.map(
			(e, i) =>
				`<path d="${e.path}" fill="none" stroke="${C.edge}" stroke-width="2.25"${async.has(i) ? ' stroke-dasharray="6 5"' : ""} marker-end="url(#a)"/>`,
		)
		.join("");
	const edgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${layout.width} ${layout.height}"><defs><marker id="a" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${C.edge}"/></marker></defs>${edges}</svg>`;

	const nodes = diagram.nodes.flatMap((n) => {
		const p = layout.nodes.get(n.id);
		if (!p) return [];
		const service: Service = SERVICES[n.kind];
		const outside = !service.cloudflare;
		return [
			h(
				"div",
				{
					position: "absolute",
					left: p.x * s,
					top: p.y * s,
					width: NODE_W * s,
					height: NODE_H * s,
					alignItems: "center",
					gap: 12 * s,
					paddingLeft: 14 * s,
					borderRadius: 8 * s,
					border: `${Math.max(1, 1.5 * s)}px ${outside ? "dashed" : "solid"} ${C.lineStrong}`,
					backgroundColor: outside ? C.bg : C.card,
				},
				img(serviceImage(n.kind), 28 * s),
				h(
					"div",
					{ flexDirection: "column", gap: 2 * s },
					h("div", { fontSize: fit(service.label, 15, 0.55) * s, color: C.ink3, lineHeight: 1.1 }, service.label),
					h("div", { fontSize: fit(n.label, 19, 0.56) * s, fontWeight: 500, color: C.ink, lineHeight: 1.1 }, n.label),
				),
			),
		];
	});

	return h(
		"div",
		{ position: "relative", width: w, height: hgt },
		img(svgUri(edgeSvg), w, { position: "absolute", left: 0, top: 0, width: w, height: hgt }),
		...nodes,
	);
}

export type OgPage =
	| { path: string; kind: "pattern"; title: string; diagram: Diagram }
	| { path: string; kind: "service"; service: ServiceId; title: string; lede: string }
	| { path: string; kind: "text"; title: string; lede: string; services: ServiceId[]; note?: string };

function patternCard(page: Extract<OgPage, { kind: "pattern" }>): Node {
	const boxW = OG_WIDTH - PAD_X * 2;
	return frame(
		brand(),
		h("div", { fontSize: 50, fontWeight: 500, lineHeight: 1.12, letterSpacing: -1.2, marginTop: 34, maxWidth: boxW }, page.title),
		h(
			"div",
			{
				flexGrow: 1,
				marginTop: 32,
				alignItems: "center",
				justifyContent: "center",
				backgroundColor: C.card,
				border: `1.5px solid ${C.line}`,
				borderRadius: 18,
				overflow: "hidden",
			},
			diagramView(page.diagram, boxW - 64, page.title.length > 44 ? 214 : 270),
		),
	);
}

function serviceCard(page: Extract<OgPage, { kind: "service" }>): Node {
	return frame(
		brand(),
		h(
			"div",
			{ flexGrow: 1, flexDirection: "column", justifyContent: "center", gap: 28 },
			img(serviceImage(page.service), 96),
			h("div", { fontSize: 72, fontWeight: 500, lineHeight: 1.05, letterSpacing: -2 }, page.title),
			h("div", { fontSize: 30, color: C.ink2, lineHeight: 1.35, maxWidth: 940 }, page.lede),
		),
	);
}

function textCard(page: Extract<OgPage, { kind: "text" }>): Node {
	return frame(
		brand(),
		h(
			"div",
			{ flexGrow: 1, flexDirection: "column", justifyContent: "center", gap: 26 },
			h("div", { fontSize: 74, fontWeight: 500, lineHeight: 1.04, letterSpacing: -2.2, maxWidth: 1000 }, page.title),
			h("div", { fontSize: 30, color: C.ink2, lineHeight: 1.35, maxWidth: 940 }, page.lede),
		),
		h(
			"div",
			{ justifyContent: "space-between", alignItems: "center" },
			logoRow(page.services, 44),
			page.note ? h("div", { fontSize: 22, color: C.ink3 }, page.note) : null,
		),
	);
}

export async function renderOg(page: OgPage): Promise<Buffer> {
	const tree = page.kind === "pattern" ? patternCard(page) : page.kind === "service" ? serviceCard(page) : textCard(page);
	const svg = await satori(tree as Parameters<typeof satori>[0], { width: OG_WIDTH, height: OG_HEIGHT, fonts: loadFonts() });
	return new Resvg(svg, { fitTo: { mode: "width", value: OG_WIDTH }, font: { loadSystemFonts: false } }).render().asPng();
}
