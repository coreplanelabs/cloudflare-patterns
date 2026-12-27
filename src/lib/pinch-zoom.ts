export interface Viewport {
	x: number;
	y: number;
	zoom: number;
}

const MAX_STEP = 0.3;

function pinchDelta(deltaY: number, deltaMode: number): number {
	const step = -deltaY * (deltaMode === 1 ? 0.1 : deltaMode ? 1 : 0.01);
	return Math.max(-MAX_STEP, Math.min(MAX_STEP, step));
}

export function pinchZoom(
	viewport: Viewport,
	point: { x: number; y: number },
	wheel: { deltaY: number; deltaMode: number },
	bounds: { min: number; max: number },
): Viewport {
	const zoom = Math.max(bounds.min, Math.min(bounds.max, viewport.zoom * 2 ** pinchDelta(wheel.deltaY, wheel.deltaMode)));
	const scale = zoom / viewport.zoom;
	return { x: point.x - (point.x - viewport.x) * scale, y: point.y - (point.y - viewport.y) * scale, zoom };
}
