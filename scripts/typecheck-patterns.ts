import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "patterns");
const only = process.argv.slice(2);
const slugs = readdirSync(ROOT).filter(
	(name) => statSync(join(ROOT, name)).isDirectory() && (only.length === 0 || only.includes(name)),
);

let failed = 0;
for (const slug of slugs) {
	const proc = Bun.spawnSync(["bunx", "tsc", "-p", join(ROOT, slug, "tsconfig.json")], {
		stdout: "pipe",
		stderr: "pipe",
	});
	if (proc.exitCode === 0) {
		console.log(`✓ ${slug}`);
	} else {
		failed++;
		console.log(`✗ ${slug}\n${proc.stdout.toString()}${proc.stderr.toString()}`);
	}
}

if (failed) process.exit(1);
