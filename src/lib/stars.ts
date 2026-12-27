import { REPO_URL } from "./site";

export const GITHUB_MARK = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.27 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"/></svg>';

async function readStars(): Promise<number | null> {
	const token = process.env.GITHUB_TOKEN;
	try {
		const response = await fetch(REPO_URL.replace("https://github.com/", "https://api.github.com/repos/"), {
			headers: {
				accept: "application/vnd.github+json",
				"user-agent": "cloudflare-patterns-site",
				...(token && { authorization: `Bearer ${token}` }),
			},
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
		const { stargazers_count: stars } = (await response.json()) as { stargazers_count?: unknown };
		if (typeof stars !== "number") throw new Error("GitHub's answer has no star count");
		return stars;
	} catch (error) {
		console.warn(`No GitHub star count: ${error instanceof Error ? error.message : error}`);
		return null;
	}
}

const stars = await readStars();

export const STARS =
	!stars ? null : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(stars);
