export interface ContainerHostOptions {
	image: string;
	instance: ContainerStartupOptions["instance"];
	env: Record<string, string>;
	port: number;
	inactivityTimeoutMs: number;
	readyTimeoutMs?: number;
}

type HostedContainer = Pick<Container, "running" | "start" | "setInactivityTimeout" | "getTcpPort" | "destroy">;

const DEFAULT_READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 100;

export class ContainerHost {
	private ready: Promise<void> | null = null;

	constructor(
		private readonly container: HostedContainer,
		private readonly options: ContainerHostOptions,
	) {}

	async resume(): Promise<void> {
		if (this.container.running) await this.container.setInactivityTimeout(this.options.inactivityTimeoutMs);
	}

	async fetch(request: Request): Promise<Response> {
		await this.ensureReady();
		return this.container.getTcpPort(this.options.port).fetch(await toContainerRequest(request));
	}

	async destroy(): Promise<void> {
		this.ready = null;
		if (this.container.running) await this.container.destroy();
	}

	private ensureReady(): Promise<void> {
		if (this.ready === null || !this.container.running) {
			this.ready = this.startAndWait().catch((error) => {
				this.ready = null;
				throw error;
			});
		}
		return this.ready;
	}

	private async startAndWait(): Promise<void> {
		if (!this.container.running) {
			this.container.start({
				image: this.options.image,
				instance: this.options.instance,
				env: this.options.env,
				enableInternet: true,
			});
		}
		try {
			await this.container.setInactivityTimeout(this.options.inactivityTimeoutMs);
			await this.waitForPort();
		} catch (error) {
			await this.container.destroy();
			throw error;
		}
	}

	private async waitForPort(): Promise<void> {
		const timeoutMs = this.options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
		const attempts = Math.max(1, Math.ceil(timeoutMs / READY_POLL_MS));
		let lastError: unknown;
		for (let attempt = 0; attempt < attempts; attempt++) {
			try {
				const probe = await this.container.getTcpPort(this.options.port).fetch("http://container/");
				await probe.body?.cancel();
				return;
			} catch (error) {
				lastError = error;
				await scheduler.wait(READY_POLL_MS);
			}
		}
		throw new Error(`Port ${this.options.port} did not accept connections within ${timeoutMs} ms: ${String(lastError)}`);
	}
}

async function toContainerRequest(request: Request): Promise<Request> {
	const url = new URL(request.url);
	const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
	return new Request(`http://container${url.pathname}${url.search}`, {
		method: request.method,
		headers: request.headers,
		body,
		signal: request.signal,
	});
}
