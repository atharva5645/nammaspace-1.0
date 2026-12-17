import type { Vec3Tuple } from '../types/scene';

export type TripPlace = { name: string; position: Vec3Tuple };
export type Trip = {
    target: Vec3Tuple;
    label: string;
    /** Walking distance left, or null when there is no route or the scene's scale is unknown. */
    metres: number | null;
};

/** Routes end at the walkable spot closest to a place, at most this far away. */
const PLACE_REACH_M = 2;

/**
 * Where the visitor is going: the end of the route still ahead, else the selected place.
 * `ahead` ends somewhere else than the place when the visitor clicked the floor to walk.
 */
export function describeTrip(ahead: Vec3Tuple[], place: TripPlace | null, unitsPerMetre: number | null): Trip | null {
    if (ahead.length < 2) return place && { target: place.position, label: place.name, metres: null };
    const target = ahead[ahead.length - 1];
    let length = 0;
    for (let i = 1; i < ahead.length; i++) length += Math.hypot(ahead[i][0] - ahead[i - 1][0], ahead[i][2] - ahead[i - 1][2]);
    const atPlace = place && Math.hypot(place.position[0] - target[0], place.position[2] - target[2]) <= PLACE_REACH_M * (unitsPerMetre ?? 1) + 0.1;
    return { target, label: atPlace ? place.name : 'Picked spot', metres: unitsPerMetre && length / unitsPerMetre };
}
