import { Files } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import { needsNewContainer, readCapped } from "./output";

interface Env {
	SANDBOXES: DurableObjectNamespace<CodeSandbox>;
}

export interface RunResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	truncated: boolean;
}

const ROUTE = /^\/sandboxes\/([a-z0-9-]{1,64})(\/run)?$/;
const MAX_CODE_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 60_000;
const KILL_AFTER_S = 2;
const DEADLINE_GRACE_MS = 10_000;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;

export class CodeSandbox extends DurableObject<Env> {
	private readonly container: Container;
	private readonly files: Files;
	private setup: Promise<void> | null = null;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		if (!ctx.container) throw new Error("The CodeSandbox container is not configured");
		const container = ctx.container;
		this.container = container;
		this.files = new Files(container);
		if (container.running) void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
	}

	async run(code: string, timeoutMs: number): Promise<RunResult> {
		await this.ensureRunning();
		try {
			await this.files.writeFile("/workspace/main.py", code);
		} catch (error) {
			if (needsNewContainer(String(error))) await this.reset();
			throw error;
		}

		const seconds = Math.ceil(timeoutMs / 1000);
		const deadline = AbortSignal.timeout(timeoutMs + KILL_AFTER_S * 1000 + DEADLINE_GRACE_MS);
		try {
			const proc = await this.container.exec(["timeout", "-k", `${KILL_AFTER_S}`, `${seconds}`, "python3", "/workspace/main.py"], {
				cwd: "/workspace",
				env: { PYTHONUNBUFFERED: "1" },
				signal: deadline,
			});
			const [stdout, stderr, exitCode] = await Promise.all([
				readCapped(proc.stdout, MAX_OUTPUT_BYTES),
				readCapped(proc.stderr, MAX_OUTPUT_BYTES),
				proc.exitCode,
			]);
			if (needsNewContainer(stderr.text)) await this.reset();
			return {
				exitCode,
				stdout: stdout.text,
				stderr: stderr.text,
				timedOut: exitCode === 124 || exitCode === 137,
				truncated: stdout.truncated || stderr.truncated,
			};
		} catch (error) {
			if (!deadline.aborted) throw error;
			await this.reset();
			return { exitCode: null, stdout: "", stderr: "The sandbox stopped answering and was replaced.", timedOut: true, truncated: false };
		}
	}

	async reset(): Promise<void> {
		this.setup = null;
		if (this.container.running) await this.container.destroy();
	}

	private ensureRunning(): Promise<void> {
		if (this.setup === null || !this.container.running) {
			this.setup = this.start().catch((error) => {
				this.setup = null;
				throw error;
			});
		}
		return this.setup;
	}

	private async start(): Promise<void> {
		const image = this.container.images.sandbox;
		if (!image) throw new Error("The sandbox image is not configured");
		if (!this.container.running) {
			this.container.start({ image, instance: "lite", enableInternet: false });
		}
		try {
			await this.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
		} catch (error) {
			await this.container.destroy();
			throw error;
		}
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		const match = ROUTE.exec(url.pathname);
		if (!match) return Response.json({ error: "Use POST /sandboxes/<name>/run or DELETE /sandboxes/<name>." }, { status: 404 });
		const sandbox = env.SANDBOXES.getByName(match[1] as string);

		if (request.method === "DELETE" && !match[2]) {
			await sandbox.reset();
			return new Response(null, { status: 204 });
		}
		if (request.method !== "POST" || !match[2]) return Response.json({ error: "Method not allowed." }, { status: 405 });

		const body = await request.json<{ code?: unknown; timeoutMs?: unknown }>().catch(() => null);
		const code = body?.code;
		if (typeof code !== "string" || code.length === 0) return Response.json({ error: "Send { code: string }." }, { status: 400 });
		if (new TextEncoder().encode(code).byteLength > MAX_CODE_BYTES) return Response.json({ error: "Code too large." }, { status: 413 });
		const requested = typeof body?.timeoutMs === "number" ? body.timeoutMs : DEFAULT_TIMEOUT_MS;
		const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, requested));

		try {
			return Response.json(await sandbox.run(code, timeoutMs));
		} catch (error) {
			console.error("sandbox run failed", { name: match[1], error: String(error) });
			return Response.json({ error: "The sandbox is not available. Try again." }, { status: 502 });
		}
	},
} satisfies ExportedHandler<Env>;
