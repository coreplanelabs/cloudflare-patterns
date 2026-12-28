import { iconSvg } from "./icons";
import {
	AlarmClock,
	AppWindow,
	Archive,
	Box,
	Braces,
	Brain,
	ChartLine,
	ChartScatter,
	Container,
	Cpu,
	Database,
	Gauge,
	Globe,
	KeyRound,
	Layers,
	Mail,
	Monitor,
	Server,
	Waypoints,
	Workflow,
} from "lucide-static";

export type ServiceGroup = "compute" | "storage" | "messaging" | "ai" | "outside";

export interface Service {
	label: string;
	product?: string;
	group: ServiceGroup;
	icon: string;
	logo?: string;
	docs?: string;
	cloudflare: boolean;
}

const DOCS = "https://developers.cloudflare.com";

export const SERVICES = {
	worker: { product: "Workers", logo: "/logos/cloudflare-workers.svg", icon: Cpu, label: "Worker", group: "compute", docs: `${DOCS}/workers/`, cloudflare: true },
	"durable-object": { product: "Durable Objects", logo: "/logos/cloudflare-durable-objects.svg", icon: Box, label: "Durable Object", group: "compute", docs: `${DOCS}/durable-objects/`, cloudflare: true },
	workflow: { product: "Workflows", logo: "/logos/cloudflare-workflows.svg", icon: Workflow, label: "Workflow", group: "compute", docs: `${DOCS}/workflows/`, cloudflare: true },
	container: { product: "Containers", logo: "/logos/cloudflare-container.svg", icon: Container, label: "Container", group: "compute", docs: `${DOCS}/containers/`, cloudflare: true },
	cron: { product: "Cron Triggers", logo: "/logos/cloudflare-workers.svg", icon: AlarmClock, label: "Cron Trigger", group: "compute", docs: `${DOCS}/workers/configuration/cron-triggers/`, cloudflare: true },
	"dynamic-worker": { product: "Dynamic Workers", logo: "/logos/cloudflare-workers.svg", icon: Braces, label: "Dynamic Worker", group: "compute", docs: `${DOCS}/dynamic-workers/`, cloudflare: true },
	"browser-rendering": { product: "Browser Rendering", logo: "/logos/cloudflare-browser-run.svg", icon: AppWindow, label: "Browser Rendering", group: "compute", docs: `${DOCS}/browser-rendering/`, cloudflare: true },
	d1: { product: "D1", logo: "/logos/cloudflare-d1.svg", icon: Database, label: "D1", group: "storage", docs: `${DOCS}/d1/`, cloudflare: true },
	kv: { product: "Workers KV", logo: "/logos/cloudflare-kv.svg", icon: KeyRound, label: "KV", group: "storage", docs: `${DOCS}/kv/`, cloudflare: true },
	r2: { product: "R2", logo: "/logos/cloudflare-r2.svg", icon: Archive, label: "R2", group: "storage", docs: `${DOCS}/r2/`, cloudflare: true },
	hyperdrive: { product: "Hyperdrive", logo: "/logos/cloudflare-hyperdrive.svg", icon: Gauge, label: "Hyperdrive", group: "storage", docs: `${DOCS}/hyperdrive/`, cloudflare: true },
	"analytics-engine": { product: "Workers Analytics Engine", logo: "/logos/cloudflare-analytics-engine.svg", icon: ChartLine, label: "Analytics Engine", group: "storage", docs: `${DOCS}/analytics/analytics-engine/`, cloudflare: true },
	pipeline: { product: "Pipelines", logo: "/logos/cloudflare-pipelines.svg", icon: Waypoints, label: "Pipeline", group: "messaging", docs: `${DOCS}/pipelines/`, cloudflare: true },
	queue: { product: "Queues", logo: "/logos/cloudflare-queues.svg", icon: Layers, label: "Queue", group: "messaging", docs: `${DOCS}/queues/`, cloudflare: true },
	"email-routing": { product: "Email Routing", logo: "/logos/cloudflare-email-routing.svg", icon: Mail, label: "Email Routing", group: "messaging", docs: `${DOCS}/email-routing/`, cloudflare: true },
	"workers-ai": { product: "Workers AI", logo: "/logos/cloudflare-ai.svg", icon: Brain, label: "Workers AI", group: "ai", docs: `${DOCS}/workers-ai/`, cloudflare: true },
	vectorize: { product: "Vectorize", logo: "/logos/cloudflare-vectorize.svg", icon: ChartScatter, label: "Vectorize", group: "ai", docs: `${DOCS}/vectorize/`, cloudflare: true },
	"ai-gateway": { product: "AI Gateway", logo: "/logos/cloudflare-ai-gateway.svg", icon: Waypoints, label: "AI Gateway", group: "ai", docs: `${DOCS}/ai-gateway/`, cloudflare: true },
	client: { icon: Monitor, label: "Client", group: "outside", cloudflare: false },
	external: { icon: Globe, label: "External API", group: "outside", cloudflare: false },
	database: { icon: Server, label: "Database", group: "outside", cloudflare: false },
} satisfies Record<string, Service>;

export type ServiceId = keyof typeof SERVICES;

export const NODE_KINDS = Object.keys(SERVICES) as [ServiceId, ...ServiceId[]];

export const CLOUDFLARE_SERVICES = NODE_KINDS.filter((id) => SERVICES[id].cloudflare) as [
	ServiceId,
	...ServiceId[],
];

export function serviceLabel(id: ServiceId): string {
	return SERVICES[id].label;
}

export const GROUP_LABELS: Record<ServiceGroup, string> = {
	compute: "Compute",
	storage: "Storage",
	messaging: "Messaging",
	ai: "AI",
	outside: "Outside Cloudflare",
};

export function serviceIcon(id: ServiceId, size: number): string {
	const service: Service = SERVICES[id];
	if (service.logo) return `<img src="${service.logo}" alt="" width="${size}" height="${size}" />`;
	return iconSvg(service.icon, size, 1.75);
}

export function productName(id: ServiceId): string {
	const service: Service = SERVICES[id];
	return `Cloudflare ${service.product ?? service.label}`;
}

export function shortProductName(id: ServiceId): string {
	const service: Service = SERVICES[id];
	return service.product ?? service.label;
}
