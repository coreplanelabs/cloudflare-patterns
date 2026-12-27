<script setup lang="ts">
import { getRectOfNodes, MarkerType, useVueFlow, VueFlow } from "@vue-flow/core";
import "@vue-flow/core/dist/style.css";
import { Download, Fullscreen, Maximize, Shrink, ZoomIn, ZoomOut } from "lucide-static";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { iconSvg } from "../../lib/icons";
import { layoutDiagram } from "../../lib/layout";
import { pinchZoom } from "../../lib/pinch-zoom";
import { type Service, SERVICES } from "../../lib/services";
import type { Diagram } from "../../lib/schema";
import CanvasEdge from "./CanvasEdge.vue";
import CanvasNode from "./CanvasNode.vue";

const props = defineProps<{ diagram: Diagram; slug: string; title: string }>();

const ZOOM = { min: 0.3, max: 2 };
const HANDLES = { flow: ["r", "l"], wrap: ["b", "t"], back: ["b", "bi"] } as const;
const ICON = {
	zoomOut: iconSvg(ZoomOut, 15),
	zoomIn: iconSvg(ZoomIn, 15),
	fit: iconSvg(Maximize, 15),
	full: iconSvg(Fullscreen, 15),
	shrink: iconSvg(Shrink, 15),
	download: iconSvg(Download, 15),
};

const layout = layoutDiagram(props.diagram);
const kinds = new Map(props.diagram.nodes.map((n) => [n.id, n]));
const nodes = props.diagram.nodes.map((n) => {
	const p = layout.nodes.get(n.id);
	return { id: n.id, type: "service", position: { x: p?.x ?? 0, y: p?.y ?? 0 }, data: { label: n.label, kind: n.kind } };
});
const edges = props.diagram.edges.map((e, i) => {
	const [sourceHandle, targetHandle] = HANDLES[layout.edges[i].route];
	return {
		id: `e${i}`,
		source: e.from,
		target: e.to,
		sourceHandle,
		targetHandle,
		type: "pattern",
		markerEnd: { type: MarkerType.ArrowClosed, color: "var(--edge)", width: 16, height: 16 },
		data: { label: e.label, async: e.async, path: layout.edges[i].path, labelX: layout.edges[i].labelX, labelY: layout.edges[i].labelY },
	};
});

const flowId = `canvas-${props.slug}`;
const { fitView, zoomIn, zoomOut, viewport, getViewport, setViewport, getNodes } = useVueFlow(flowId);
const frame = ref<HTMLElement | null>(null);
const full = ref(false);
const exporting = ref(false);
const zoomPercent = computed(() => `${Math.round(viewport.value.zoom * 100)}%`);

function refit() {
	fitView({ padding: 0.14, maxZoom: 1.1 });
}

function onWheel(event: WheelEvent) {
	if (!event.ctrlKey && !event.metaKey) return;
	event.preventDefault();
	event.stopPropagation();
	const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
	setViewport(pinchZoom(getViewport(), { x: event.clientX - box.left, y: event.clientY - box.top }, event, ZOOM));
}

async function toggleFullscreen() {
	if (document.fullscreenElement) await document.exitFullscreen();
	else await frame.value?.requestFullscreen();
}

function onFullscreenChange() {
	full.value = document.fullscreenElement === frame.value;
	requestAnimationFrame(refit);
}

function background(element: Element): string {
	for (let node: Element | null = element; node; node = node.parentElement) {
		const color = getComputedStyle(node).backgroundColor;
		if (color && color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color)) return color;
	}
	return "#ffffff";
}

async function downloadPng() {
	const pane = frame.value?.querySelector<HTMLElement>(".vue-flow__transformationpane");
	if (!frame.value || !pane) return;
	exporting.value = true;
	try {
		await nextTick();
		const { toPng } = await import("html-to-image");
		const rect = getRectOfNodes(getNodes.value);
		const pad = 48;
		const width = Math.ceil(rect.width + pad * 2);
		const height = Math.ceil(rect.height + pad * 2 + 40);
		const dataUrl = await toPng(pane, {
			backgroundColor: background(frame.value),
			pixelRatio: 2,
			width,
			height,
			style: { width: `${width}px`, height: `${height}px`, transform: `translate(${pad - rect.x}px, ${pad - rect.y}px) scale(1)` },
		});
		const link = document.createElement("a");
		link.href = dataUrl;
		link.download = `${props.slug}.png`;
		link.click();
	} finally {
		exporting.value = false;
	}
}

let resize: ResizeObserver | undefined;
onMounted(() => {
	document.addEventListener("fullscreenchange", onFullscreenChange);
	let last = "";
	resize = new ResizeObserver(([entry]) => {
		const size = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
		if (last && size !== last) requestAnimationFrame(refit);
		last = size;
	});
	if (frame.value) resize.observe(frame.value);
});
onBeforeUnmount(() => {
	document.removeEventListener("fullscreenchange", onFullscreenChange);
	resize?.disconnect();
});

function openDocs(id: string) {
	const kind = kinds.get(id)?.kind;
	const docs: string | undefined = kind ? (SERVICES[kind] as Service).docs : undefined;
	if (docs) window.open(docs, "_blank", "noopener");
}
</script>

<template>
	<div ref="frame" class="cv-frame" role="figure" :aria-label="`Diagram: ${title}`" :class="{ 'cv-full': full, 'cv-exporting': exporting }" @wheel.capture="onWheel">
		<VueFlow
			:id="flowId"
			:nodes="nodes"
			:edges="edges"
			:nodes-draggable="false"
			:nodes-connectable="false"
			:edges-updatable="false"
			:elements-selectable="false"
			:delete-key-code="null"
			:zoom-on-scroll="false"
			:pan-on-scroll="false"
			:zoom-on-double-click="false"
			:prevent-scrolling="false"
			:min-zoom="ZOOM.min"
			:max-zoom="ZOOM.max"
			:fit-view-on-init="true"
			class="cv-flow"
			@nodes-initialized="refit"
			@node-click="openDocs($event.node.id)"
		>
			<template #node-service="nodeProps">
				<CanvasNode :data="nodeProps.data" />
			</template>
			<template #edge-pattern="edgeProps">
				<CanvasEdge v-bind="edgeProps" />
			</template>
		</VueFlow>

		<div class="cv-legend" aria-hidden="true">
			<span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="currentColor" stroke-width="1.5" /></svg>request</span>
			<span><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="currentColor" stroke-width="1.5" stroke-dasharray="5 4" /></svg>async</span>
			<span class="cv-hint">Drag to pan · pinch, Ctrl or ⌘ scroll to zoom</span>
		</div>

		<div class="cv-controls">
			<button type="button" aria-label="Zoom out" title="Zoom out" @click="zoomOut()" v-html="ICON.zoomOut" />
			<span class="cv-zoom">{{ zoomPercent }}</span>
			<button type="button" aria-label="Zoom in" title="Zoom in" @click="zoomIn()" v-html="ICON.zoomIn" />
			<button type="button" aria-label="Fit to view" title="Fit to view" @click="refit" v-html="ICON.fit" />
			<button
				type="button"
				:aria-label="full ? 'Exit full screen' : 'Full screen'"
				:title="full ? 'Exit full screen' : 'Full screen'"
				@click="toggleFullscreen"
				v-html="full ? ICON.shrink : ICON.full"
			/>
			<button type="button" aria-label="Download PNG" title="Download PNG" @click="downloadPng" v-html="ICON.download" />
		</div>
	</div>
</template>
