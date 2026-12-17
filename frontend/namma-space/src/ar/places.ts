import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneConfig, Vec3Tuple, VenuePoi } from '../types/scene';

/** A place people can walk to or start from in AR. */
export type ArPlace = {
    poi: VenuePoi;
    /** The place itself, such as a door or a sofa. */
    position: Vec3Tuple;
    /** The closest floor spot where someone can stand. */
    standing: Vec3Tuple;
};

/** Pointing at something closer than this gives a poor direction. */
const MIN_SIGHTING_M = 2.5;

const verifiedPois = (scene: SceneConfig) => (scene.pois ?? []).filter((poi) => poi.coordinateStatus === 'verified' && poi.viewerPosition);

/** AR needs a map to route on, and two places to work out where the phone is. */
export function supportsAr(scene: SceneConfig): boolean {
    return Boolean(scene.walkableMap) && verifiedPois(scene).length >= 2;
}

export function arPlaces(scene: SceneConfig, grid: WalkableGrid): ArPlace[] {
    return verifiedPois(scene).flatMap((poi) => {
        const position = poi.viewerPosition!;
        const standing = grid.standingPoint(position);
        return standing ? [{ poi, position, standing }] : [];
    });
}

/** Places to aim at from `start`, farthest first, as distance makes the direction more exact. */
export function landmarksFrom(places: ArPlace[], start: ArPlace, grid: WalkableGrid): ArPlace[] {
    const metres = (place: ArPlace) => Math.hypot(place.position[0] - start.standing[0], place.position[2] - start.standing[2]) / grid.unitsPerMetre;
    return places.filter((place) => place !== start && metres(place) >= MIN_SIGHTING_M).sort((a, b) => metres(b) - metres(a));
}

export function arLink(sceneId: string, to?: string | null, at?: string | null): string {
    const params = new URLSearchParams({ view: 'ar', scene: sceneId });
    if (to) params.set('to', to);
    if (at) params.set('at', at);
    return `?${params}`;
}
