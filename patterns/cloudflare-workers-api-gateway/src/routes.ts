export interface Env {
	USERS?: ApiService;
	ORDERS?: ApiService;
	BILLING?: ApiService;
	SEARCH?: ApiService;
}

export interface ApiService extends Fetcher {
	getOpenAPISpec(): Promise<OpenAPISpec>;
}

export interface OpenAPISpec {
	paths: Record<string, Record<string, unknown>>;
	components?: { schemas?: Record<string, unknown> };
}

export type ServiceName = keyof Env;

const TABLE: [prefix: string, service: ServiceName][] = [
	["/v1/users", "USERS"],
	["/v1/sessions", "USERS"],
	["/v1/orders", "ORDERS"],
	["/v1/refunds", "ORDERS"],
	["/v1/billing", "BILLING"],
	["/v1/search", "SEARCH"],
];

export const ROUTES = TABLE.map(([prefix, service]) => ({ prefix, service })).sort((a, b) => b.prefix.length - a.prefix.length);

export const SERVICES = [...new Set(TABLE.map(([, service]) => service))];

export function matchRoute(pathname: string) {
	return ROUTES.find(({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`)) ?? null;
}
