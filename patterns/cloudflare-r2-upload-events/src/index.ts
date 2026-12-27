interface Env {
	UPLOADS: R2Bucket;
	DB: D1Database;
}

interface R2Notification {
	account: string;
	bucket: string;
	action: "PutObject" | "CopyObject" | "CompleteMultipartUpload" | "DeleteObject" | "LifecycleDeletion";
	object: { key: string; size?: number; eTag?: string };
	eventTime: string;
}

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export default {
	async fetch(request, env): Promise<Response> {
		const match = new URL(request.url).pathname.match(/^\/uploads\/(incoming\/[\w.-]{1,200})$/);
		if (request.method !== "PUT" || !match) return new Response("Not found", { status: 404 });

		const length = Number(request.headers.get("content-length"));
		if (!length) return Response.json({ error: "content-length is required" }, { status: 411 });
		if (length > MAX_UPLOAD_BYTES) return Response.json({ error: "uploads are limited to 100 MB" }, { status: 413 });

		const object = await env.UPLOADS.put(match[1], request.body, {
			httpMetadata: { contentType: request.headers.get("content-type") ?? "application/octet-stream" },
		});
		return Response.json({ key: object.key, etag: object.etag }, { status: 201 });
	},

	async queue(batch, env): Promise<void> {
		for (const message of batch.messages) {
			const event = message.body;
			try {
				if (event.action === "DeleteObject" || event.action === "LifecycleDeletion") {
					await env.DB.prepare("UPDATE objects SET deleted_at = ? WHERE key = ?").bind(event.eventTime, event.object.key).run();
					message.ack();
					continue;
				}

				const head = await env.UPLOADS.head(event.object.key);
				if (!head) {
					message.ack();
					continue;
				}

				await env.DB.prepare(
					`INSERT INTO objects (key, size, etag, content_type, uploaded_at) VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT (key) DO UPDATE SET size = excluded.size, etag = excluded.etag,
					   content_type = excluded.content_type, uploaded_at = excluded.uploaded_at, deleted_at = NULL
					 WHERE excluded.uploaded_at >= objects.uploaded_at`,
				)
					.bind(head.key, head.size, head.etag, head.httpMetadata?.contentType ?? null, head.uploaded.toISOString())
					.run();
				message.ack();
			} catch (error) {
				console.error("indexing failed", { key: event.object.key, error: String(error) });
				message.retry({ delaySeconds: 30 });
			}
		}
	},
} satisfies ExportedHandler<Env, R2Notification>;
