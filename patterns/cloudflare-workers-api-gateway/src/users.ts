import { WorkerEntrypoint } from "cloudflare:workers";

const USERS = [
	{ id: "usr_1", name: "Ada Lovelace", email: "ada@example.com" },
	{ id: "usr_2", name: "Grace Hopper", email: "grace@example.com" },
];

const SPEC = {
	paths: {
		"/v1/users": { get: { operationId: "listUsers", summary: "List users", responses: { "200": { description: "The users" } } } },
		"/v1/users/{id}": {
			get: {
				operationId: "getUser",
				summary: "Get one user",
				parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
				responses: { "200": { description: "The user" }, "404": { description: "No such user" } },
			},
		},
	},
};

export default class Users extends WorkerEntrypoint {
	async fetch(request: Request): Promise<Response> {
		const requestId = request.headers.get("x-request-id") ?? "";
		const { pathname } = new URL(request.url);
		if (request.method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405 });
		if (pathname === "/v1/users") return Response.json({ users: USERS, requestId });
		const match = pathname.match(/^\/v1\/users\/([^/]+)$/);
		const user = match && USERS.find((u) => u.id === match[1]);
		if (user) return Response.json({ user, requestId });
		return Response.json({ error: "Not found", path: pathname }, { status: 404 });
	}

	async getOpenAPISpec() {
		return SPEC;
	}
}
