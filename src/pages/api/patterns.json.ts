import type { APIRoute } from "astro";
import { degitCommand, deploysSeveralWorkers, getPatterns, patternFiles } from "../../lib/patterns";
import { productName } from "../../lib/services";
import { deployUrl, patternSourceUrl, SITE_URL } from "../../lib/site";

export interface IndexedPattern {
	slug: string;
	title: string;
	description: string;
	services: string[];
	tags: string[];
	authors: { name: string; github: string }[];
	added: string;
	url: string;
	sourceUrl: string;
	deployUrl: string | null;
	degit: string;
	diagram: unknown;
	readme: string;
	files: { path: string; language: string; code: string }[];
}

export const GET: APIRoute = async () => {
	const patterns = await getPatterns();
	const index: IndexedPattern[] = patterns.map(({ entry }) => ({
		slug: entry.id,
		title: entry.data.title,
		description: entry.data.description,
		services: entry.data.services.map((id) => productName(id)),
		tags: entry.data.tags,
		authors: entry.data.authors,
		added: entry.data.added.toISOString().slice(0, 10),
		url: `${SITE_URL}/patterns/${entry.id}`,
		sourceUrl: patternSourceUrl(entry.id),
		deployUrl: deploysSeveralWorkers(entry.id) ? null : deployUrl(entry.id),
		degit: degitCommand(entry.id),
		diagram: entry.data.diagram,
		readme: entry.body ?? "",
		files: patternFiles(entry.id).map((f) => ({ path: f.name, language: f.lang, code: f.code })),
	}));
	return new Response(JSON.stringify({ patterns: index }), { headers: { "content-type": "application/json" } });
};
