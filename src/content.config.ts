import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { patternSchema } from "./lib/schema";

const patterns = defineCollection({
	loader: glob({
		pattern: "*/README.md",
		base: "./patterns",
		generateId: ({ entry }) => entry.split("/")[0],
	}),
	schema: patternSchema,
});

export const collections = { patterns };
