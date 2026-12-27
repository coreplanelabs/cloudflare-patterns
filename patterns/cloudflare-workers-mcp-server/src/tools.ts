import { DOCS, type Doc } from "./docs";

type Property =
	| { type: "string"; minLength?: number; maxLength: number; description: string }
	| { type: "integer"; minimum: number; maximum: number; default: number; description: string };

interface InputSchema {
	type: "object";
	properties: Record<string, Property>;
	required?: string[];
	additionalProperties: false;
}

export interface ToolResult {
	content: { type: "text"; text: string }[];
	structuredContent?: unknown;
	isError?: true;
}

interface Tool {
	name: string;
	title: string;
	description: string;
	inputSchema: InputSchema;
	run(args: Record<string, unknown>): ToolResult;
}

const MAX_RESULT_CHARS = 20_000;
const MAX_QUERY_CHARS = 200;
const SEARCH_LIMIT = 5;
const SEARCH_LIMIT_MAX = 20;

export function toolResult(value: unknown): ToolResult {
	const text = JSON.stringify(value, null, 2);
	if (text.length <= MAX_RESULT_CHARS) return { content: [{ type: "text", text }], structuredContent: value };
	return {
		content: [{ type: "text", text: `${text.slice(0, MAX_RESULT_CHARS)}\n\n[Cut at ${MAX_RESULT_CHARS} characters. Ask for less, for example with a lower limit.]` }],
	};
}

export function toolError(message: string): ToolResult {
	return { content: [{ type: "text", text: message }], isError: true };
}

export function validate(schema: InputSchema, args: Record<string, unknown>): string | null {
	for (const name of schema.required ?? []) {
		if (args[name] === undefined) return `${name} is required.`;
	}
	for (const [name, value] of Object.entries(args)) {
		const property = schema.properties[name];
		if (!property) return `Unknown argument ${name}. This tool takes ${Object.keys(schema.properties).join(", ") || "no arguments"}.`;
		if (property.type === "string") {
			if (typeof value !== "string") return `${name} must be a string.`;
			if (value.trim().length < (property.minLength ?? 0)) return `${name} must not be empty.`;
			if (value.length > property.maxLength) return `${name} must be at most ${property.maxLength} characters.`;
		} else {
			if (typeof value !== "number" || !Number.isInteger(value)) return `${name} must be a whole number.`;
			if (value < property.minimum || value > property.maximum) return `${name} must be between ${property.minimum} and ${property.maximum}.`;
		}
	}
	return null;
}

function normalize(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function summary(doc: Doc) {
	return { slug: doc.slug, title: doc.title, tags: doc.tags, url: doc.url };
}

export function searchDocs(docs: Doc[], query: string, limit: number) {
	const terms = normalize(query).split(" ").filter(Boolean);
	const matches = docs
		.map((doc) => {
			const title = normalize(doc.title);
			const tags = normalize(doc.tags.join(" "));
			const body = normalize(doc.body);
			const score = terms.reduce((sum, term) => sum + (title.includes(term) ? 5 : 0) + (tags.includes(term) ? 3 : 0) + (body.includes(term) ? 1 : 0), 0);
			return { doc, score };
		})
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title));
	return { total: matches.length, docs: matches.slice(0, limit).map(({ doc }) => summary(doc)) };
}

const TOOL_LIST: Tool[] = [
	{
		name: "search_docs",
		title: "Search the help center",
		description:
			"Search the help center articles by keywords, for example reset password or export csv. Returns the best matches with their slug, title, tags and url. Call get_doc with a slug to read one.",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", minLength: 1, maxLength: MAX_QUERY_CHARS, description: "What to look for, in a few words" },
				limit: { type: "integer", minimum: 1, maximum: SEARCH_LIMIT_MAX, default: SEARCH_LIMIT, description: "The most articles to return" },
			},
			required: ["query"],
			additionalProperties: false,
		},
		run(args) {
			const found = searchDocs(DOCS, args.query as string, (args.limit as number | undefined) ?? SEARCH_LIMIT);
			if (!found.total) return toolResult({ ...found, hint: "No article matches. Try other words, or list_topics for what the help center covers." });
			return toolResult(found);
		},
	},
	{
		name: "get_doc",
		title: "Read a help center article",
		description: "Read one help center article in full: its title, tags, url and text.",
		inputSchema: {
			type: "object",
			properties: { slug: { type: "string", minLength: 1, maxLength: 100, description: "The article's slug, from search_docs" } },
			required: ["slug"],
			additionalProperties: false,
		},
		run(args) {
			const slug = (args.slug as string).trim();
			const doc = DOCS.find((item) => item.slug === slug);
			if (!doc) return toolError(`There is no article called ${slug}. search_docs returns the slugs.`);
			return toolResult(doc);
		},
	},
	{
		name: "list_topics",
		title: "List help center topics",
		description: "List the topics the help center covers, with the number of articles for each.",
		inputSchema: { type: "object", properties: {}, additionalProperties: false },
		run() {
			const counts = new Map<string, number>();
			for (const doc of DOCS) for (const tag of doc.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
			return toolResult({ topics: [...counts].map(([topic, articles]) => ({ topic, articles })).sort((a, b) => b.articles - a.articles || a.topic.localeCompare(b.topic)) });
		},
	},
];

export const TOOLS = new Map(TOOL_LIST.map((tool) => [tool.name, tool]));

export const TOOL_DEFINITIONS = TOOL_LIST.map(({ name, title, description, inputSchema }) => ({
	name,
	title,
	description,
	inputSchema,
	annotations: { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));
