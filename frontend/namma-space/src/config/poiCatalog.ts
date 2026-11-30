import type { VenuePoi } from '../types/scene';

/**
 * POIs are isolated by venue because Room-001 and Supermarket-001 use different
 * viewer-space transforms. Do not copy coordinates between lists.
 *
 * To place a POI: replace the null fields with measured values from the matching
 * scene, set `coordinateStatus` to `verified`, and provide a nearby viewpoint.
 * `floorMapPosition` is normalized: [0, 0] is the floor-map's top-left and
 * [1, 1] is its bottom-right. Placeholder records deliberately do not render.
 */
export const poisBySceneId: Record<string, VenuePoi[]> = {
    'room-001': [
        {
            id: 'room-001-placeholder-poi',
            name: 'Add Room-001 POI',
            category: 'Setup required',
            viewerPosition: null,
            floorMapPosition: null,
            viewpoint: null,
            coordinateStatus: 'placeholder'
        }
    ],
    'supermarket-001': [
        {
            id: 'supermarket-001-placeholder-poi',
            name: 'Add Supermarket-001 POI',
            category: 'Setup required',
            viewerPosition: null,
            floorMapPosition: null,
            viewpoint: null,
            coordinateStatus: 'placeholder'
        }
    ],
    playroom: [
        {
            id: 'playroom-placeholder-poi',
            name: 'Add Playroom POI',
            category: 'Setup required',
            viewerPosition: null,
            floorMapPosition: null,
            viewpoint: null,
            coordinateStatus: 'placeholder'
        }
    ]
};
