import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SERVICES, type ServiceId } from "../src/lib/services";

const ROOT = join(import.meta.dir, "..");
const dir = join(ROOT, "patterns");
const rows = readdirSync(dir)
	.filter((slug) => statSync(join(dir, slug)).isDirectory() && existsSync(join(dir, slug, "README.md")))
	.map((slug) => {
		const source = readFileSync(join(dir, slug, "README.md"), "utf8");
		const data = Bun.YAML.parse(source.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "") as { title: string; services: ServiceId[] };
		const services = data.services.map((id) => ("product" in SERVICES[id] ? SERVICES[id].product : SERVICES[id].label)).join(", ");
		return { title: data.title, line: `| [${data.title}](patterns/${slug}) | ${services} |` };
	})
	.sort((a, b) => a.title.localeCompare(b.title));
const table = ["| Pattern | Services |", "| --- | --- |", ...rows.map((row) => row.line)].join("\n");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");
writeFileSync(join(ROOT, "README.md"), readme.replace(/\| Pattern \| Services \|\n\| --- \| --- \|\n(?:\|.*\|\n)*/, `${table}\n`));
