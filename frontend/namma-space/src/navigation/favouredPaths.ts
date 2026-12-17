import type { Vec3Tuple, VenuePoi } from '../types/scene';

/** A route someone walked and recorded; searching for its place shows this route. Points are on the floor. */
export type FavouredPath = { id: string; name: string; position: Vec3Tuple; points: Vec3Tuple[] };
export type FavouredPaths = Record<string, FavouredPath[]>;

const STORAGE_KEY = 'nammaspace:favoured-paths-v1';
const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
const flatDistance = (a: Vec3Tuple, b: Vec3Tuple) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export function readFavouredPaths(): FavouredPaths {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as FavouredPaths : {};
    } catch { return {}; }
}

export function saveFavouredPaths(paths: FavouredPaths) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(paths));
}

/** Adds a path; one with the same name is replaced. */
export function withFavouredPath(paths: FavouredPath[], path: FavouredPath): FavouredPath[] {
    return [...paths.filter((other) => !sameName(other.name, path.name)), path];
}

export function favouredPathTo(paths: FavouredPath[], poi: VenuePoi): FavouredPath | null {
    return paths.find((path) => sameName(path.name, poi.name)) ?? null;
}

/** Search entries for paths whose name is not already a place in the scene. */
export function favouredPois(paths: FavouredPath[], pois: VenuePoi[]): VenuePoi[] {
    return paths.filter((path) => !pois.some((poi) => sameName(poi.name, path.name))).map((path) => ({
        id: path.id,
        name: path.name,
        category: 'Favoured path',
        viewerPosition: path.position,
        floorMapPosition: null,
        viewpoint: null,
        coordinateStatus: 'verified'
    }));
}

export function pathLength(points: Vec3Tuple[]): number {
    return points.slice(1).reduce((sum, point, i) => sum + flatDistance(points[i], point), 0);
}

/**
 * The recorded path from where the visitor is: it joins at the nearest recorded point and follows the rest.
 * `connect` finds a walkable way to that point when the visitor is more than `unit` (1 m) away from it.
 */
export function followFavouredPath(points: Vec3Tuple[], from: Vec3Tuple, unit: number,
    connect: (from: Vec3Tuple, to: Vec3Tuple) => Vec3Tuple[] | null): Vec3Tuple[] {
    const distances = points.map((point) => flatDistance(point, from));
    const nearest = Math.min(...distances);
    // Where a path comes back past itself, join the earlier pass so no part is skipped
    const join = distances.findIndex((distance) => distance <= nearest + unit * 0.3);
    const rest = points.slice(join);
    const start: Vec3Tuple = [from[0], rest[0][1], from[2]];
    const lead = nearest > unit ? connect(from, rest[0]) : null;
    return [...(lead ?? [start]), ...rest];
}
