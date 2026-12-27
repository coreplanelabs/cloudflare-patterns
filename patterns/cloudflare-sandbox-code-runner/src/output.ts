export interface Captured {
	text: string;
	truncated: boolean;
}

export async function readCapped(stream: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Captured> {
	if (!stream) return { text: "", truncated: false };
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let truncated = false;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		const room = maxBytes - size;
		if (value.byteLength > room) {
			chunks.push(value.subarray(0, room));
			size = maxBytes;
			truncated = true;
			await reader.cancel();
			break;
		}
		chunks.push(value);
		size += value.byteLength;
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { text: new TextDecoder().decode(bytes), truncated };
}

const BROKEN_CONTAINER = /cannot fork|fork: retry|fork: Resource temporarily unavailable|No space left on device|ENOSPC/;

export function needsNewContainer(output: string): boolean {
	return BROKEN_CONTAINER.test(output);
}
