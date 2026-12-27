import vue from "@astrojs/vue";
import { defineConfig } from "astro/config";

export default defineConfig({
	site: "https://cloudflarepatterns.com",
	trailingSlash: "never",
	build: { format: "file" },
	integrations: [vue()],
	markdown: {
		shikiConfig: { themes: { light: "github-light", dark: "vesper" }, defaultColor: false },
	},
});
