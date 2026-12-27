import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { patternSchema } from "../src/lib/schema";

const ROOT = join(import.meta.dir, "..", "patterns");
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REQUIRED_FILES = ["README.md", "package.json", "wrangler.jsonc", "tsconfig.json", "src/index.ts"];
const REQUIRED_SECTIONS = ["## When to use it", "## How it works", "## How it breaks in production", "## Deploy"];

const problems: { file: string; message: string }[] = [];
const report = (file: string, message: string) => problems.push({ file, message });

function frontmatter(source: string): unknown {
	const match = source.match(/^---\n([\s\S]*?)\n---\n/);
	if (!match) return null;
	return Bun.YAML.parse(match[1]);
}

const slugs = readdirSync(ROOT).filter((name) => statSync(join(ROOT, name)).isDirectory());

for (const slug of slugs) {
	const dir = join(ROOT, slug);
	const rel = (file: string) => `patterns/${slug}/${file}`;

	if (!SLUG.test(slug)) report(rel(""), "folder name must be lowercase words joined by dashes");

	for (const file of REQUIRED_FILES) {
		if (!existsSync(join(dir, file))) report(rel(file), "this file is required");
	}
	if (!existsSync(join(dir, "README.md"))) continue;

	const readme = readFileSync(join(dir, "README.md"), "utf8");
	const data = frontmatter(readme);
	if (!data) {
		report(rel("README.md"), "README.md must start with YAML frontmatter between --- lines");
	} else {
		const parsed = patternSchema.safeParse(data);
		if (!parsed.success) {
			for (const issue of parsed.error.issues) {
				report(rel("README.md"), `frontmatter ${issue.path.join(".") || "(root)"}: ${issue.message}`);
			}
		}
	}

	const lines = readme.split("\n");
	for (const section of REQUIRED_SECTIONS) {
		if (!lines.includes(section)) report(rel("README.md"), `add a "${section}" section`);
	}
	const order = REQUIRED_SECTIONS.map((section) => lines.indexOf(section)).filter((index) => index >= 0);
	if (order.some((index, i) => i > 0 && index < order[i - 1])) report(rel("README.md"), `put the sections in this order: ${REQUIRED_SECTIONS.join(", ")}`);
	const body = readme.replace(/^---\n[\s\S]*?\n---\n/, "");
	if (body.trimStart().split("\n")[0] !== REQUIRED_SECTIONS[0]) report(rel("README.md"), `start the README, after the frontmatter, with "${REQUIRED_SECTIONS[0]}"`);
	if (/\u2014/.test(readme)) report(rel("README.md"), "replace the em dashes with a comma, a colon or a full stop");

	if (existsSync(join(dir, "package.json"))) {
		const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		if (pkg.name !== slug) report(rel("package.json"), `"name" must be "${slug}"`);
		if (!pkg.scripts?.deploy) report(rel("package.json"), 'add a "deploy" script that runs wrangler deploy');
		if (!pkg.devDependencies?.wrangler) report(rel("package.json"), "add wrangler to devDependencies");
	}

	if (existsSync(join(dir, "wrangler.jsonc"))) {
		const config = (await import(join(dir, "wrangler.jsonc"))).default;
		if (config.name !== slug) report(rel("wrangler.jsonc"), `"name" must be "${slug}"`);
		if (config.main !== "src/index.ts") report(rel("wrangler.jsonc"), '"main" must be "src/index.ts"');
		if (!config.compatibility_date) report(rel("wrangler.jsonc"), "set a compatibility_date");
		if (config.account_id) report(rel("wrangler.jsonc"), "remove account_id so anyone can deploy the pattern");
		const ids = JSON.stringify(config).match(/"(database_id|id)":\s*"[0-9a-f-]{20,}"/g);
		if (ids) report(rel("wrangler.jsonc"), `remove resource ids (${ids.join(", ")}); Wrangler creates the resources on deploy`);
	}
}

if (problems.length) {
	for (const p of problems) {
		console.log(process.env.GITHUB_ACTIONS ? `::error file=${p.file}::${p.message}` : `✗ ${p.file}: ${p.message}`);
	}
	console.log(`\n${problems.length} problem${problems.length === 1 ? "" : "s"} in ${slugs.length} patterns.`);
	process.exit(1);
}

console.log(`✓ ${slugs.length} patterns are valid.`);
