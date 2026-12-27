import type { APIRoute, GetStaticPaths } from "astro";
import { type OgPage, renderOg } from "../../lib/og";
import { getPatterns } from "../../lib/patterns";
import { CLOUDFLARE_SERVICES, SERVICES, type Service, type ServiceId } from "../../lib/services";

export const getStaticPaths = (async () => {
	const patterns = await getPatterns();
	const used = CLOUDFLARE_SERVICES.filter((s) => patterns.some((p) => p.entry.data.services.includes(s)));
	const withLogo = used.filter((s, i) => {
		const logo = (SERVICES[s] as Service).logo;
		return logo && used.findIndex((o) => (SERVICES[o] as Service).logo === logo) === i;
	});
	const product = (s: ServiceId) => (SERVICES[s] as Service).product ?? SERVICES[s].label;
	const pages: OgPage[] = [
		{
			path: "index",
			kind: "text",
			title: "Architecture patterns for building on Cloudflare.",
			lede: "Open-source patterns with a diagram, the full code and notes from running them in production.",
			services: withLogo,
		},
		{
			path: "patterns",
			kind: "text",
			title: "All Cloudflare patterns",
			lede: "Patterns for Workers, Durable Objects, Queues, Workflows, D1, R2, KV and more.",
			services: withLogo,
		},
		{
			path: "why",
			kind: "text",
			title: "Why I started Cloudflare Patterns",
			lede: "Coding agents made Cloudflare easy to start on. They still walk into the same traps I did. So I'm writing them down.",
			services: [],
			note: "Boris Tane",
		},
		...patterns.map(
			(p): OgPage => ({ path: `patterns/${p.entry.id}`, kind: "pattern", title: p.entry.data.title, diagram: p.entry.data.diagram }),
		),
		...used.map(
			(s): OgPage => ({
				path: `services/${s}`,
				kind: "service",
				service: s,
				title: `Cloudflare ${product(s)} examples`,
				lede: `Patterns built on Cloudflare ${product(s)}, each with a diagram and code you can deploy.`,
			}),
		),
	];
	return pages.map((page) => ({ params: { path: page.path }, props: { page } }));
}) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ props }) => {
	const png = await renderOg((props as { page: OgPage }).page);
	return new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
};
