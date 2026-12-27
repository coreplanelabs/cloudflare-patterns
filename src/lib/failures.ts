export function failureModes(body: string | undefined): string[] {
	const section = body?.split(/^## How it breaks in production\s*$/m)[1]?.split(/^## /m)[0] ?? "";
	return [...section.matchAll(/^\*\*(.+?)\*\*/gm)].map((m) => m[1].replaceAll("`", ""));
}
