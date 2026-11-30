import type { RouteNavigationConfig } from '../types/scene';

/**
 * Playroom desktop-navigation source of truth.
 *
 * The floor map is a normalized 2D coordinate system: [0, 0] is its top-left,
 * [1, 1] its bottom-right. Its transform maps it to PlayCanvas world space as:
 *   world = origin + xAxis * (u * width) + yAxis * (v * height)
 *
 * Measure `origin`, both unit-length in-floor axes, width, height, every walkable
 * polygon, obstacle polygon, and Playroom POI before setting `enabled` to true.
 * Do not use scene bounds as a walkable polygon: they include walls and furniture.
 */
export const playroomNavigation: RouteNavigationConfig = {
    enabled: false,
    map: null,
    walkableAreas: [],
    obstacles: [],
    gridResolution: 72
};
