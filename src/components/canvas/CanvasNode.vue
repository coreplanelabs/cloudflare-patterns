<script setup lang="ts">
import { Handle, Position } from "@vue-flow/core";
import { computed } from "vue";
import { NODE_H, NODE_W } from "../../lib/layout";
import { SERVICES, type ServiceId, serviceIcon } from "../../lib/services";

const props = defineProps<{ data: { label: string; kind: ServiceId } }>();
const service = computed(() => SERVICES[props.data.kind]);
const icon = computed(() => serviceIcon(props.data.kind, 28));
</script>

<template>
	<div
		class="cv-node"
		:class="[`g-${service.group}`, { linked: service.docs }]"
		:style="{ width: `${NODE_W}px`, height: `${NODE_H}px` }"
		:title="service.docs ? `${service.label}: open the docs` : service.label"
	>
		<Handle id="l" type="target" :position="Position.Left" class="cv-handle" />
		<Handle id="t" type="target" :position="Position.Top" class="cv-handle" />
		<Handle id="bi" type="target" :position="Position.Bottom" class="cv-handle" />
		<span class="cv-icon" v-html="icon" />
		<span class="cv-text">
			<span class="cv-kind">{{ service.label }}</span>
			<span class="cv-label">{{ data.label }}</span>
		</span>
		<Handle id="r" type="source" :position="Position.Right" class="cv-handle" />
		<Handle id="b" type="source" :position="Position.Bottom" class="cv-handle" />
	</div>
</template>
