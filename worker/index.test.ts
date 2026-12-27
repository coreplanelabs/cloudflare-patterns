import { describe, expect, test } from "bun:test";
import { canonicalRedirect } from "./index";

describe("canonicalRedirect", () => {
	test("sends the other domains to cloudflarepatterns.com with the same path and query", () => {
		for (const host of ["cfpatterns.com", "www.cfpatterns.com", "cloudflarepatterns.dev", "www.cloudflarepatterns.dev", "www.cloudflarepatterns.com"]) {
			const response = canonicalRedirect(new Request(`https://${host}/patterns/cloudflare-r2-data-lake?q=lake`));
			expect(response?.status).toBe(301);
			expect(response?.headers.get("location")).toBe("https://cloudflarepatterns.com/patterns/cloudflare-r2-data-lake?q=lake");
		}
	});

	test("keeps the method for MCP posts", () => {
		const response = canonicalRedirect(new Request("https://cfpatterns.com/mcp", { method: "POST", body: "{}" }));
		expect(response?.status).toBe(308);
		expect(response?.headers.get("location")).toBe("https://cloudflarepatterns.com/mcp");
	});

	test("serves the canonical domain and local dev as they are", () => {
		expect(canonicalRedirect(new Request("https://cloudflarepatterns.com/patterns"))).toBeNull();
		expect(canonicalRedirect(new Request("http://localhost:8787/patterns"))).toBeNull();
	});
});
