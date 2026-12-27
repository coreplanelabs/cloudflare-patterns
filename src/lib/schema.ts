import { z } from "astro/zod";
import { CLOUDFLARE_SERVICES, NODE_KINDS, SERVICES } from "./services";

const id = z.string().regex(/^[a-z][a-z0-9-]*$/, "use lowercase letters, digits and dashes");

const node = z.object({
	id,
	kind: z.enum(NODE_KINDS),
	label: z.string().min(1).max(20),
});

const edge = z.object({
	from: id,
	to: id,
	label: z.string().max(24).optional(),
	async: z.boolean().default(false),
});

export const diagramSchema = z
	.object({
		nodes: z.array(node).min(2).max(10),
		edges: z.array(edge).min(1).max(16),
	})
	.superRefine((diagram, ctx) => {
		const ids = new Set<string>();
		for (const n of diagram.nodes) {
			if (ids.has(n.id)) ctx.addIssue({ code: "custom", message: `duplicate node id "${n.id}"` });
			ids.add(n.id);
		}
		for (const e of diagram.edges) {
			for (const end of [e.from, e.to]) {
				if (!ids.has(end)) ctx.addIssue({ code: "custom", message: `edge refers to unknown node "${end}"` });
			}
			if (e.from === e.to) ctx.addIssue({ code: "custom", message: `edge from "${e.from}" to itself` });
		}
	});

export const patternSchema = z
	.object({
		title: z.string().min(8).max(70),
		description: z.string().min(40).max(180),
		services: z.array(z.enum(CLOUDFLARE_SERVICES)).min(1),
		tags: z.array(id).max(6).default([]),
		authors: z
			.array(
				z.object({
					name: z.string().min(1),
					github: z.string().regex(/^[A-Za-z0-9-]+$/, "GitHub username, without @"),
				}),
			)
			.min(1),
		added: z.coerce.date(),
		diagram: diagramSchema,
	})
	.superRefine((pattern, ctx) => {
		const drawn = new Set(
			pattern.diagram.nodes.map((n) => n.kind).filter((kind) => SERVICES[kind].cloudflare),
		);
		for (const kind of drawn) {
			if (!pattern.services.includes(kind)) {
				ctx.addIssue({ code: "custom", message: `the diagram draws a ${kind} node, so add "${kind}" to services` });
			}
		}
		for (const service of pattern.services) {
			if (!drawn.has(service)) {
				ctx.addIssue({ code: "custom", message: `services lists "${service}" but the diagram has no ${service} node` });
			}
		}
	});

export type Pattern = z.infer<typeof patternSchema>;
export type Diagram = z.infer<typeof diagramSchema>;
