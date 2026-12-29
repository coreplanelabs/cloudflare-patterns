import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const slug = process.argv[2];
if (!slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
	console.error("Usage: bun run new <pattern-name>   (lowercase words joined by dashes, e.g. kv-edge-config)");
	process.exit(1);
}

const target = join(import.meta.dir, "..", "patterns", slug);
if (existsSync(target)) {
	console.error(`patterns/${slug} already exists.`);
	process.exit(1);
}

cpSync(join(import.meta.dir, "template"), target, { recursive: true });

const today = new Date().toISOString().slice(0, 10);
const fill = (dir: string) => {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			fill(path);
			continue;
		}
		const text = readFileSync(path, "utf8").replaceAll("__SLUG__", slug).replaceAll("__DATE__", today);
		writeFileSync(path, text);
	}
};
fill(target);

console.log(`Created patterns/${slug}. Next:
  1. Write the Worker in patterns/${slug}/src/index.ts and its bindings in \`cloudflare.config.ts\`
  2. Fill in the frontmatter, diagram and sections in patterns/${slug}/README.md
  3. bun install && bun run dev, then open http://localhost:4321/patterns/${slug}
  4. bun run check`);
