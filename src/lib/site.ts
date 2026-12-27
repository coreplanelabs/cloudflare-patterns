export const SITE_URL = "https://cloudflarepatterns.com";
export const REPO = "coreplanelabs/cloudflare-patterns";
export const REPO_URL = `https://github.com/${REPO}`;

export function patternSourceUrl(slug: string): string {
	return `${REPO_URL}/tree/main/patterns/${slug}`;
}

export function editUrl(slug: string): string {
	return `${REPO_URL}/edit/main/patterns/${slug}/README.md`;
}

export function deployUrl(slug: string): string {
	return `https://deploy.workers.cloudflare.com/?url=${encodeURIComponent(patternSourceUrl(slug))}`;
}

export const MCP_URL = `${SITE_URL}/mcp`;
export const MCP_NAME = "cloudflare-patterns";
