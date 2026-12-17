import type { Vec3Tuple } from '../types/scene';

export type ScreenPoint = { x: number; y: number };

/** Anything nearer than this to the camera plane projects to wild screen positions. */
const NEAR = 0.1;
/** How far past the canvas edge a line still runs, so its cut end stays out of sight. */
const MARGIN = 40;

export type ScreenView = {
    eye: Vec3Tuple;
    /** Unit vector the camera looks along. */
    forward: Vec3Tuple;
    /** Screen position of a point in front of the camera. */
    project: (point: Vec3Tuple) => ScreenPoint;
    width: number;
    height: number;
};

const depth = ({ eye, forward }: ScreenView, p: Vec3Tuple) =>
    (p[0] - eye[0]) * forward[0] + (p[1] - eye[1]) * forward[1] + (p[2] - eye[2]) * forward[2];

const between = (a: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple =>
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Start and end (0 to 1) of the part of a line inside the canvas, or null when it misses the canvas. */
function visibleSpan(a: ScreenPoint, b: ScreenPoint, width: number, height: number): [number, number] | null {
    const dx = b.x - a.x, dy = b.y - a.y;
    let from = 0, to = 1;
    for (const [step, room] of [[-dx, a.x + MARGIN], [dx, width + MARGIN - a.x], [-dy, a.y + MARGIN], [dy, height + MARGIN - a.y]]) {
        if (step === 0) {
            if (room < 0) return null;
        } else if (step < 0) from = Math.max(from, room / step);
        else to = Math.min(to, room / step);
    }
    return from <= to ? [from, to] : null;
}

/**
 * The visible parts of a world-space line as screen lines. Parts behind the camera are cut off:
 * projected as they are, they would come out mirrored, as stray lines across the picture.
 */
export function projectPath(points: Vec3Tuple[], view: ScreenView): ScreenPoint[][] {
    const pieces: ScreenPoint[][] = [];
    let open = false;
    for (let i = 1; i < points.length; i++) {
        let [a, b] = [points[i - 1], points[i]];
        const da = depth(view, a), db = depth(view, b);
        if (da < NEAR && db < NEAR) { open = false; continue; }
        if (da < NEAR) a = between(a, b, (NEAR - da) / (db - da));
        if (db < NEAR) b = between(a, b, (depth(view, a) - NEAR) / (depth(view, a) - db));
        const start = view.project(a), end = view.project(b);
        const span = visibleSpan(start, end, view.width, view.height);
        if (!span) { open = false; continue; }
        const at = (t: number): ScreenPoint => ({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t });
        if (!open || da < NEAR || span[0] > 0) pieces.push([at(span[0])]);
        pieces[pieces.length - 1].push(at(span[1]));
        open = db >= NEAR && span[1] === 1;
    }
    return pieces;
}

/** Screen position of one point, or null when it is behind the camera or outside the canvas. */
export function projectPoint(point: Vec3Tuple, view: ScreenView): ScreenPoint | null {
    if (depth(view, point) < NEAR) return null;
    const { x, y } = view.project(point);
    return x >= -MARGIN && y >= -MARGIN && x <= view.width + MARGIN && y <= view.height + MARGIN ? { x, y } : null;
}

/**
 * Follows a visitor along a route and returns the part still ahead. It only moves forward,
 * so a route that comes back past itself does not skip the loop in between.
 */
export function createRouteProgress(route: Vec3Tuple[]): (position: Vec3Tuple) => Vec3Tuple[] {
    let leg = 0;
    const nearestOn = (index: number, [x, , z]: Vec3Tuple) => {
        const a = route[index], b = route[index + 1];
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const length = dx * dx + dz * dz;
        const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / length)) : 1;
        const point = between(a, b, t);
        return { point, distance: Math.hypot(point[0] - x, point[2] - z) };
    };
    return (position) => {
        if (route.length < 2) return route;
        let here = nearestOn(leg, position);
        while (leg + 2 < route.length) {
            const next = nearestOn(leg + 1, position);
            if (next.distance > here.distance) break;
            leg++;
            here = next;
        }
        return [here.point, ...route.slice(leg + 1)];
    };
}
