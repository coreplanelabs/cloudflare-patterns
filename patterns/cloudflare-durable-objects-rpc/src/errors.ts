const PREFIX = "rpc-exception:";

export type ErrorStatus = 400 | 404 | 409 | 422 | 500;

export class RpcException extends Error {
	constructor(
		readonly status: ErrorStatus,
		readonly detail: string,
	) {
		super(`[${status}] ${detail}`);
		this.name = "RpcException";
	}
}

export function toRpcError(error: unknown): unknown {
	if (!(error instanceof RpcException)) return error;
	return new Error(`${PREFIX}${JSON.stringify({ status: error.status, detail: error.detail })}`);
}

export function fromRpcError(error: unknown): unknown {
	if (!(error instanceof Error)) return error;
	const at = error.message.indexOf(PREFIX);
	if (at === -1) return error;
	try {
		const { status, detail } = JSON.parse(error.message.slice(at + PREFIX.length)) as { status: ErrorStatus; detail: string };
		return new RpcException(status, detail);
	} catch {
		return error;
	}
}

export async function encodingErrors<T>(work: () => T | Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		throw toRpcError(error);
	}
}

export function decodingStub<T extends object>(stub: T): T {
	return new Proxy(stub, {
		get(target, property) {
			if (property === "then") return undefined;
			const value = Reflect.get(target, property);
			if (typeof value !== "function") return value;
			return async (...args: unknown[]) => {
				try {
					return await Reflect.apply(value, target, args);
				} catch (error) {
					throw fromRpcError(error);
				}
			};
		},
	});
}

export interface RpcResult<T> {
	error?: { status: ErrorStatus; detail: string };
	result?: T;
}

export async function asResult<T>(work: () => Promise<T>): Promise<RpcResult<T>> {
	try {
		return { result: await work() };
	} catch (error) {
		const decoded = fromRpcError(error);
		if (decoded instanceof RpcException) return { error: { status: decoded.status, detail: decoded.detail } };
		console.error("ledger call failed", { error: String(error) });
		return { error: { status: 500, detail: "The ledger is unavailable." } };
	}
}
