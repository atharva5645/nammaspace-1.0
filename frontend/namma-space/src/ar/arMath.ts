import type { WalkableGrid } from '../navigation/walkableGrid';
import type { Vec3Tuple } from '../types/scene';

/**
 * Geometry of AR navigation, free of any browser API.
 *
 * Two frames, both right-handed and Y-up:
 * - "scene": the viewer world space of the 3D scene, where places and the walkable map live.
 * - "phone": metres, with an arbitrary origin and heading that the phone's tracking chose.
 *
 * A heading is the angle of a horizontal direction around Y, atan2(x, z). It grows towards the left.
 */

const DEG = 180 / Math.PI;

/** Walking this close to the end of the route counts as arriving. */
/** Within this of the end, the walk is done: close enough to see the place and reach it. */
export const ARRIVE_M = 2;
/** Further than this from the route, a new one is planned. */
export const OFF_ROUTE_M = 1.2;

export function headingOf(direction: Vec3Tuple): number {
    return Math.atan2(direction[0], direction[2]);
}

/** Wraps an angle to -180..180 degrees (in radians). */
export function wrapAngle(angle: number): number {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/**
 * Compass direction the phone faces. Looking almost straight down or up, the view direction has no
 * useful heading, so the top edge of the phone is used instead.
 */
export function phoneHeading(forward: Vec3Tuple, up: Vec3Tuple): number {
    if (Math.abs(forward[1]) < 0.9) return headingOf(forward);
    const sign = forward[1] < 0 ? 1 : -1;
    return headingOf([up[0] * sign, 0, up[2] * sign]);
}

/** Ties the phone frame to the scene: `scenePoint` and `phonePoint` are the same spot on the floor. */
export type Alignment = {
    /** Rotation around Y that turns phone headings into scene headings. */
    yaw: number;
    unitsPerMetre: number;
    scenePoint: Vec3Tuple;
    phonePoint: Vec3Tuple;
};

/**
 * Works out the alignment from one sighting: someone stands at `standing` (a floor point) and points
 * the phone at `landmark`. Null when the two are too close together to give a direction.
 */
export function alignFromSighting(sighting: {
    standing: Vec3Tuple;
    landmark: Vec3Tuple;
    phoneFloor: Vec3Tuple;
    heading: number;
    unitsPerMetre: number;
}): Alignment | null {
    const { standing, landmark, phoneFloor, heading, unitsPerMetre } = sighting;
    const dx = landmark[0] - standing[0], dz = landmark[2] - standing[2];
    if (Math.hypot(dx, dz) < 0.5 * unitsPerMetre) return null;
    return {
        yaw: wrapAngle(Math.atan2(dx, dz) - heading),
        unitsPerMetre,
        scenePoint: standing,
        phonePoint: phoneFloor
    };
}

function turn(x: number, z: number, yaw: number): [number, number] {
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    return [x * cos + z * sin, z * cos - x * sin];
}

export function phoneToScene(a: Alignment, p: Vec3Tuple): Vec3Tuple {
    const [x, z] = turn(p[0] - a.phonePoint[0], p[2] - a.phonePoint[2], a.yaw);
    return [
        a.scenePoint[0] + x * a.unitsPerMetre,
        a.scenePoint[1] + (p[1] - a.phonePoint[1]) * a.unitsPerMetre,
        a.scenePoint[2] + z * a.unitsPerMetre
    ];
}

export function sceneToPhone(a: Alignment, p: Vec3Tuple): Vec3Tuple {
    const [x, z] = turn(p[0] - a.scenePoint[0], p[2] - a.scenePoint[2], -a.yaw);
    return [
        a.phonePoint[0] + x / a.unitsPerMetre,
        a.phonePoint[1] + (p[1] - a.scenePoint[1]) / a.unitsPerMetre,
        a.phonePoint[2] + z / a.unitsPerMetre
    ];
}

export type RouteProgress = {
    /** Closest point on the route. */
    point: Vec3Tuple;
    /** Route point that follows it. */
    nextIndex: number;
    /** Distance from the route, and distance left along it, in scene units. */
    offRoute: number;
    remaining: number;
};

export function routeProgress(points: Vec3Tuple[], position: Vec3Tuple): RouteProgress {
    let best: RouteProgress = { point: points[0], nextIndex: Math.min(1, points.length - 1), offRoute: Infinity, remaining: 0 };
    let bestT = 0;
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const square = dx * dx + dz * dz;
        const t = square ? Math.max(0, Math.min(1, ((position[0] - a[0]) * dx + (position[2] - a[2]) * dz) / square)) : 0;
        const point: Vec3Tuple = [a[0] + dx * t, a[1] + (b[1] - a[1]) * t, a[2] + dz * t];
        const offRoute = Math.hypot(position[0] - point[0], position[2] - point[2]);
        if (offRoute < best.offRoute) {
            best = { point, nextIndex: i, offRoute, remaining: 0 };
            bestT = t;
        }
    }
    if (best.offRoute === Infinity) return { ...best, offRoute: flatDistance(points[0], position) };
    for (let i = best.nextIndex; i < points.length; i++) {
        best.remaining += flatDistance(points[i - 1], points[i]) * (i === best.nextIndex ? 1 - bestT : 1);
    }
    return best;
}

export function flatDistance(a: Vec3Tuple, b: Vec3Tuple): number {
    return Math.hypot(b[0] - a[0], b[2] - a[2]);
}

/** The route point `distance` scene units further on from `progress`, or the end. */
export function pointAhead(points: Vec3Tuple[], progress: RouteProgress, distance: number): Vec3Tuple {
    let from = progress.point;
    for (let i = progress.nextIndex; i < points.length; i++) {
        const length = flatDistance(from, points[i]);
        if (length >= distance && length > 0) {
            const t = distance / length;
            return [0, 1, 2].map((axis) => from[axis] + (points[i][axis] - from[axis]) * t) as Vec3Tuple;
        }
        distance -= length;
        from = points[i];
    }
    return points[points.length - 1];
}

/** Evenly spaced points on the part of the route still ahead, for drawing arrows. */
export function arrowPoints(points: Vec3Tuple[], progress: RouteProgress, spacing: number, reach: number): Vec3Tuple[] {
    const last = Math.min(progress.remaining, reach);
    const result: Vec3Tuple[] = [];
    // Spaced from the destination backwards, so arrows stay put on the floor while someone walks
    for (let d = progress.remaining % spacing; d <= last; d += spacing) result.push(pointAhead(points, progress, d));
    return result;
}

export type Guidance = {
    kind: 'arrived' | 'turn-around' | 'left' | 'right' | 'straight';
    text: string;
    /** Where to head, clockwise in degrees from where the phone points. 0 is straight ahead. */
    bearing: number;
    metres: number;
};

const side = (angle: number) => (angle > 0 ? 'left' : 'right');

/** "1 m", "7 m": whole metres, as the position is not more exact than that. */
export function formatMetres(metres: number): string {
    return `${Math.max(1, Math.round(metres))} m`;
}

/** Where a place is as seen by someone facing `heading`. */
export function describeSide(position: Vec3Tuple, heading: number, target: Vec3Tuple): string {
    const angle = wrapAngle(Math.atan2(target[0] - position[0], target[2] - position[2]) - heading) * DEG;
    if (Math.abs(angle) < 35) return 'in front of you';
    if (Math.abs(angle) > 145) return 'behind you';
    return `on your ${side(angle)}`;
}

/** The next instruction for someone at `position` facing `heading`, all in the scene frame. */
export function guide(points: Vec3Tuple[], progress: RouteProgress, position: Vec3Tuple, heading: number, unitsPerMetre: number): Guidance {
    const metres = progress.remaining / unitsPerMetre;
    const ahead = pointAhead(points, progress, 1.5 * unitsPerMetre);
    const angle = wrapAngle(Math.atan2(ahead[0] - position[0], ahead[2] - position[2]) - heading) * DEG;
    const bearing = -angle;
    const toEnd = flatDistance(position, points[points.length - 1]) / unitsPerMetre;
    if (metres < ARRIVE_M && toEnd < ARRIVE_M) return { kind: 'arrived', text: 'You have reached your destination', bearing, metres };
    if (Math.abs(angle) > 135) return { kind: 'turn-around', text: 'Turn around', bearing, metres };
    if (Math.abs(angle) > 35) return { kind: side(angle), text: `Turn ${side(angle)}`, bearing, metres };

    const bend = nextBend(points, progress, unitsPerMetre);
    const text = bend
        ? `Go straight ${formatMetres(bend.metres)}, then turn ${side(bend.angle)}`
        : `Go straight ${formatMetres(metres)}`;
    return { kind: 'straight', text, bearing, metres };
}

function nextBend(points: Vec3Tuple[], progress: RouteProgress, unitsPerMetre: number): { metres: number; angle: number } | null {
    const next = points[progress.nextIndex];
    if (progress.nextIndex >= points.length - 1) return null;
    const current = Math.atan2(next[0] - progress.point[0], next[2] - progress.point[2]);
    let walked = flatDistance(progress.point, next);
    if (walked < 0.05 * unitsPerMetre) return null;
    for (let i = progress.nextIndex; i < points.length - 1; i++) {
        const after = pointAhead(points, { point: points[i], nextIndex: i + 1, offRoute: 0, remaining: 0 }, 1.5 * unitsPerMetre);
        const angle = wrapAngle(Math.atan2(after[0] - points[i][0], after[2] - points[i][2]) - current) * DEG;
        if (Math.abs(angle) > 35 && flatDistance(points[i], after) > 0.4 * unitsPerMetre) return { metres: walked / unitsPerMetre, angle };
        walked += flatDistance(points[i], points[i + 1]);
    }
    return null;
}

/**
 * Counts steps from the accelerometer, for phones without AR tracking. Feed it the length of the
 * acceleration including gravity. Returns the number of new steps.
 */
export class StepDetector {
    private gravity: number | null = null;
    private armed = true;
    private lastTime = 0;
    private lastPeak = -Infinity;
    private pending = false;

    add(magnitude: number, timeMs: number): number {
        if (!Number.isFinite(magnitude)) return 0;
        if (this.gravity === null) {
            this.gravity = magnitude;
            this.lastTime = timeMs;
            return 0;
        }
        const dt = Math.max(0, Math.min(0.2, (timeMs - this.lastTime) / 1000));
        this.lastTime = timeMs;
        this.gravity += (magnitude - this.gravity) * Math.min(1, dt / 0.8);
        const bounce = magnitude - this.gravity;
        if (bounce < 0.2) this.armed = true;
        if (!this.armed || bounce < 1 || timeMs - this.lastPeak < 320) return 0;

        this.armed = false;
        const walking = timeMs - this.lastPeak < 1300;
        this.lastPeak = timeMs;
        if (!walking) {
            // A single bump is not walking; count it once a second one follows
            this.pending = true;
            return 0;
        }
        const steps = this.pending ? 2 : 1;
        this.pending = false;
        return steps;
    }
}

/** Average step length of an adult walking indoors. */
const STEP_M = 0.65;

/** Someone heading within this many degrees of the route is taken to be following it. */
const FOLLOWING_DEG = 50;

/**
 * New x and z after `count` steps towards `heading`. Someone who follows the route moves along it and
 * is eased onto it, which hides most of the drift of step counting. Anyone else moves freely, but
 * not through walls.
 */
export function walkSteps(grid: WalkableGrid, from: Vec3Tuple, heading: number, count: number, route: Vec3Tuple[]): [number, number] {
    const unit = grid.unitsPerMetre;
    const distance = count * STEP_M * unit;
    if (route.length > 1) {
        const progress = routeProgress(route, from);
        const ahead = pointAhead(route, progress, unit);
        const off = (target: Vec3Tuple, origin: Vec3Tuple) => Math.abs(wrapAngle(Math.atan2(target[0] - origin[0], target[2] - origin[2]) - heading));
        const angle = Math.min(off(ahead, progress.point), off(ahead, from));
        if (progress.offRoute < OFF_ROUTE_M * unit && progress.remaining > 0.1 * unit && angle * DEG < FOLLOWING_DEG) {
            const next = pointAhead(route, progress, distance * Math.cos(angle));
            const keep = 0.7 ** count;
            return [next[0] + (from[0] - progress.point[0]) * keep, next[2] + (from[2] - progress.point[2]) * keep];
        }
    }
    const parts = Math.ceil(distance / (0.1 * unit));
    let [x, z] = [from[0], from[2]];
    for (let i = 0; i < parts; i++) [x, z] = grid.slide(x, z, x + (Math.sin(heading) * distance) / parts, z + (Math.cos(heading) * distance) / parts);
    return [x, z];
}

/**
 * Drops corners that stray less than `tolerance` from a straight walk. Noise in the walkable map
 * leaves kinks of a few centimetres, which would otherwise be announced as turns.
 */
export function simplifyRoute(points: Vec3Tuple[], tolerance: number): Vec3Tuple[] {
    if (points.length < 3) return points;
    const [first, last] = [points[0], points[points.length - 1]];
    let farthest = 0, index = 0;
    for (let i = 1; i < points.length - 1; i++) {
        const { offRoute } = routeProgress([first, last], points[i]);
        if (offRoute > farthest) [farthest, index] = [offRoute, i];
    }
    if (farthest <= tolerance) return [first, last];
    return [...simplifyRoute(points.slice(0, index + 1), tolerance), ...simplifyRoute(points.slice(index), tolerance).slice(1)];
}

/** Rotation of the camera for a deviceorientation event (angles in degrees), as a quaternion x, y, z, w. */
export function deviceQuaternion(alpha: number, beta: number, gamma: number, screenAngle: number): [number, number, number, number] {
    const [x, y, z] = [beta / DEG / 2, alpha / DEG / 2, -gamma / DEG / 2];
    const [c1, c2, c3] = [Math.cos(x), Math.cos(y), Math.cos(z)];
    const [s1, s2, s3] = [Math.sin(x), Math.sin(y), Math.sin(z)];
    // Euler order YXZ, then look out of the back of the phone, then undo the screen rotation
    const device: Quaternion = [
        s1 * c2 * c3 + c1 * s2 * s3,
        c1 * s2 * c3 - s1 * c2 * s3,
        c1 * c2 * s3 - s1 * s2 * c3,
        c1 * c2 * c3 + s1 * s2 * s3
    ];
    const half = -screenAngle / DEG / 2;
    return multiply(multiply(device, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]), [0, 0, Math.sin(half), Math.cos(half)]);
}

type Quaternion = [number, number, number, number];

function multiply(a: Quaternion, b: Quaternion): Quaternion {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ];
}
