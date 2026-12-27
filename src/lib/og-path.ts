export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

export function ogPathFor(pathname: string): string {
	const clean = pathname.replace(/(\/index)?\.html$/, "").replace(/\/$/, "");
	if (!clean || clean === "/404") return "/og/index.png";
	return `/og${clean}.png`;
}
