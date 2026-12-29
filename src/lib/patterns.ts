import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { type CollectionEntry, getCollection } from "astro:content";
import { REPO } from "./site";
import { failureModes } from "./failures";

export interface PatternEntry {
	entry: CollectionEntry<"patterns">;
	failures: string[];
}

export async function getPatterns(): Promise<PatternEntry[]> {
	const entries = await getCollection("patterns");
	return [...entries]
		.sort((a, b) => b.data.added.getTime() - a.data.added.getTime() || a.id.localeCompare(b.id))
		.map((entry) => ({ entry, failures: failureModes(entry.body) }));
}

export interface PatternFile {
	name: string;
	lang: "ts" | "js" | "jsonc" | "sql" | "toml";
	code: string;
}

const LANG: Record<string, PatternFile["lang"]> = {
	".ts": "ts",
	".js": "js",
	".jsonc": "jsonc",
	".json": "jsonc",
	".sql": "sql",
	".toml": "toml",
};

function walk(dir: string): string[] {
	return readdirSync(dir)
		.sort()
		.flatMap((name) => {
			const path = join(dir, name);
			return statSync(path).isDirectory() ? walk(path) : [path];
		});
}

export function deploysSeveralWorkers(slug: string): boolean {
	const vite = join(process.cwd(), "patterns", slug, "vite.config.ts");
	return existsSync(vite) && readFileSync(vite, "utf8").includes("auxiliaryWorkers");
}

export function patternFiles(slug: string): PatternFile[] {
	const root = join(process.cwd(), "patterns", slug);
	return [...["src", "migrations"].flatMap((dir) => (existsSync(join(root, dir)) ? walk(join(root, dir)) : [])), join(root, "cloudflare.config.ts"), join(root, "vite.config.ts")]
		.filter((path) => LANG[extname(path)])
		.map((path) => ({ name: relative(root, path), lang: LANG[extname(path)], code: readFileSync(path, "utf8") }));
}

export function degitCommand(slug: string): string {
	return `npx degit ${REPO}/patterns/${slug} ${slug}`;
}
