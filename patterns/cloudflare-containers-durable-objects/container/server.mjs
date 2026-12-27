import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 8080);
const INSTANCE = process.env.INSTANCE ?? "unknown";
const startedAt = new Date().toISOString();

const server = createServer(async (req, res) => {
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	const body = Buffer.concat(chunks);
	res.writeHead(200, { "content-type": "application/json" });
	res.end(
		JSON.stringify({
			instance: INSTANCE,
			startedAt,
			method: req.method,
			path: req.url,
			bodyBytes: body.length,
		}),
	);
});

server.listen(PORT, "0.0.0.0");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
