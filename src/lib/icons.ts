export function iconSvg(svg: string, size = 16, strokeWidth = 1.75, cls = ""): string {
	return svg
		.replace(/\s*class="[^"]*"/, cls ? ` class="${cls}"` : "")
		.replace(/width="24"/, `width="${size}"`)
		.replace(/height="24"/, `height="${size}"`)
		.replace(/stroke-width="2"/, `stroke-width="${strokeWidth}"`)
		.replace(/\n\s*/g, " ")
		.replace(/<svg /, '<svg aria-hidden="true" ');
}

export function iconInner(svg: string): string {
	return svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/\n\s*/g, "");
}
