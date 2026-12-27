interface Env {}

export default {
	async fetch(request, env): Promise<Response> {
		return new Response("Hello from __SLUG__");
	},
} satisfies ExportedHandler<Env>;
