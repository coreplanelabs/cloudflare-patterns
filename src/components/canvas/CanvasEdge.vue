<script setup lang="ts">
import { BaseEdge, EdgeLabelRenderer } from "@vue-flow/core";
import { computed } from "vue";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
	id: string;
	markerEnd: string;
	data: { label?: string; async: boolean; path: string; labelX: number; labelY: number };
}>();

const style = computed(() => ({
	fill: "none",
	stroke: "var(--edge)",
	strokeWidth: 1.25,
	strokeDasharray: props.data.async ? "6 5" : undefined,
}));
</script>

<template>
	<BaseEdge :id="id" :path="data.path" :marker-end="markerEnd" :style="style" :class="{ 'cv-async': data.async }" />
	<EdgeLabelRenderer v-if="data.label">
		<div class="cv-edge-label nodrag nopan" :style="{ transform: `translate(${data.labelX}px, ${data.labelY}px) translate(-50%, -50%)` }">
			{{ data.label }}
		</div>
	</EdgeLabelRenderer>
</template>
