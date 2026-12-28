import { type Env, runExecute, runSearch } from "./sandbox";

const MAX_CODE_CHARS = 20_000;

const RULES = `Write one async arrow function with no parameters, in plain JavaScript (no TypeScript types). \`codemode\` is a global: do not declare it as a parameter. Put each statement on its own line. Return a small value: pick the fields you need, filter and count inside the code. console.log output comes back too.`;

const SEARCH_DESCRIPTION = `Search the API's OpenAPI spec to find the endpoints you need. \`await codemode.spec()\` returns { info, paths }, where paths maps each path to its methods and every $ref is already resolved.

${RULES}

Example, the paths and summaries that mention alerts:
async () => {
  const spec = await codemode.spec();
  const out = [];
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (path.includes("alerts")) out.push({ method: method.toUpperCase(), path, summary: op.summary });
    }
  }
  return out;
}`;

const EXECUTE_DESCRIPTION = `Call the API. Use search first to find the paths. \`await codemode.request({ method, path, query?, body? })\` returns the parsed response body. path is the path from the spec with its parameters filled in, or a link the API returned. A request that fails, or that the API answers with a status outside 2xx, throws an Error whose message has the status and the API's answer; wrap calls in try/catch when one failure should not end the run. Every request in one run shares a 29 second budget, so run independent requests with Promise.all.

${RULES}

Example, the forecast for a latitude and longitude, which takes two requests:
async () => {
  const point = await codemode.request({ method: "GET", path: "/points/39.7456,-97.0892" });
  const forecast = await codemode.request({ method: "GET", path: point.properties.forecast });
  return forecast.properties.periods.slice(0, 3).map((p) => ({ name: p.name, temperature: p.temperature, unit: p.temperatureUnit, summary: p.shortForecast }));
}`;

const INPUT_SCHEMA = {
	type: "object",
	properties: { code: { type: "string", minLength: 1, maxLength: MAX_CODE_CHARS, description: "An async arrow function with no parameters, as JavaScript source" } },
	required: ["code"],
	additionalProperties: false,
} as const;

export interface ToolResult {
	content: { type: "text"; text: string }[];
	isError?: boolean;
}

interface Tool {
	name: string;
	title: string;
	description: string;
	inputSchema: typeof INPUT_SCHEMA;
	annotations: Record<string, boolean | string>;
	run(env: Env, code: string): Promise<ToolResult>;
}

const TOOL_LIST: Tool[] = [
	{
		name: "search",
		title: "Search the API spec",
		description: SEARCH_DESCRIPTION,
		inputSchema: INPUT_SCHEMA,
		annotations: { title: "Search the API spec", readOnlyHint: true, openWorldHint: false },
		run: runSearch,
	},
	{
		name: "execute",
		title: "Call the API",
		description: EXECUTE_DESCRIPTION,
		inputSchema: INPUT_SCHEMA,
		annotations: { title: "Call the API", readOnlyHint: true, openWorldHint: true },
		run: runExecute,
	},
];

export const TOOLS = new Map(TOOL_LIST.map((tool) => [tool.name, tool]));

export const TOOL_DEFINITIONS = TOOL_LIST.map(({ run: _run, ...definition }) => definition);

export function toolError(message: string): ToolResult {
	return { content: [{ type: "text", text: message }], isError: true };
}

export function validate(args: Record<string, unknown>): string | null {
	const extra = Object.keys(args).find((key) => key !== "code");
	if (extra) return `Unknown argument ${extra}. This tool takes code.`;
	if (typeof args.code !== "string" || !args.code.trim()) return "code is required: an async arrow function with no parameters.";
	if (args.code.length > MAX_CODE_CHARS) return `code must be at most ${MAX_CODE_CHARS} characters.`;
	return null;
}
