import { useMemo } from 'react';

import { FloorMap } from '../ar/FloorMap';
import { createRouteProgress } from '../navigation/screenPath';
import { describeTrip } from '../navigation/trip';
import type { TripPlace } from '../navigation/trip';
import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneBounds, Vec3Tuple } from '../types/scene';
import './minimap.css';

/** `heading` is in radians around the up axis; 0 looks along +z. */
export type MinimapPose = { position: Vec3Tuple; heading: number };

type MinimapProps = {
    pose: MinimapPose;
    /** Null for scenes without a walkable map: those show the outline of the space. */
    grid: WalkableGrid | null;
    bounds: SceneBounds;
    route: Vec3Tuple[];
    place: TripPlace | null;
};

/** Corner map of the 3D viewer, for every scene: where the visitor is, where they are going, and the way there. */
export function Minimap({ pose, grid, bounds, route, place }: MinimapProps) {
    const routeAhead = useMemo(() => createRouteProgress(route), [route]);
    const ahead = routeAhead(pose.position);
    const trip = describeTrip(ahead, place, grid?.unitsPerMetre ?? null);
    return (
        <aside className="ns-minimap" aria-label="Map of this space">
            <FloorMap className="ns-minimap-floor" grid={grid} bounds={bounds} position={pose.position} heading={pose.heading} route={ahead} target={trip?.target ?? null} />
            {trip && <p><span>{trip.label}</span>{trip.metres !== null && <span>{trip.metres.toFixed(1)} m</span>}</p>}
        </aside>
    );
}
