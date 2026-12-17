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
    'sac-auditorium': [
        {
            id: 'stage',
            name: 'Stage',
            category: 'Stage',
            description: 'The raised wooden stage: five speakers along its front edge, wooden risers in the middle and dark curtains on both sides.',
            keywords: ['stage', 'manch', 'platform', 'performance', 'front', 'podium', 'backdrop', 'curtain', 'parda'],
            radius: 2,
            photo: '/images/places/sac-auditorium/stage.jpg',
            viewerPosition: [-3.92, -1.22, 5.71],
            floorMapPosition: [0.239, 0.7931],
            viewpoint: { position: [-2.788, 0.18, 4.061], lookAt: [-3.92, -1.22, 5.71] },
            coordinateStatus: 'verified'
        },
        {
            id: 'stage-steps',
            name: 'Stage steps',
            category: 'Stairs',
            description: 'Steps from the floor in front of the stage up onto it, next to the side exit door.',
            keywords: ['steps', 'stairs', 'seedhi', 'sidhi', 'stage entry', 'way to stage'],
            radius: 0.6,
            photo: '/images/places/sac-auditorium/stage-steps.jpg',
            viewerPosition: [-0.5, -1.45, 5.9],
            floorMapPosition: [0.4964, 0.8061],
            viewpoint: { position: [-0.331, -0.22, 3.907], lookAt: [-0.5, -1.45, 5.9] },
            coordinateStatus: 'verified'
        },
        {
            id: 'speakers',
            name: 'Stage speakers',
            category: 'Feature',
            description: 'Five stage monitor speakers along the front edge of the stage, with a sound mixer box beside them.',
            keywords: ['speaker', 'speakers', 'sound', 'audio', 'monitor', 'mixer'],
            radius: 0.5,
            photo: '/images/places/sac-auditorium/speakers.jpg',
            viewerPosition: [-2.216, -1.03, 4.157],
            floorMapPosition: [0.3673, 0.6869],
            viewpoint: { position: [-1.216, -0.213, 2.349], lookAt: [-2.216, -1.03, 4.157] },
            coordinateStatus: 'verified'
        },
        {
            id: 'risers',
            name: 'Stage risers',
            category: 'Stage',
            description: 'Two wooden platform boxes standing in the middle of the stage.',
            keywords: ['platform', 'boxes', 'wooden boxes', 'riser'],
            radius: 0.8,
            photo: '/images/places/sac-auditorium/risers.jpg',
            viewerPosition: [-4.784, -1.013, 6.47],
            floorMapPosition: [0.174, 0.845],
            viewpoint: { position: [-3.595, 0.09, 4.862], lookAt: [-4.784, -1.013, 6.47] },
            coordinateStatus: 'verified'
        },
        {
            id: 'side-exit',
            name: 'Side exit door',
            category: 'Exit',
            description: 'Wooden exit door at the front left of the hall (facing the stage), beside the stage steps, with a green exit sign above it.',
            keywords: ['exit', 'door', 'darwaza', 'way out', 'emergency exit', 'side door', 'bahar'],
            radius: 0.6,
            photo: '/images/places/sac-auditorium/side-exit.jpg',
            viewerPosition: [1.525, -0.6, 5.793],
            floorMapPosition: [0.6488, 0.7987],
            viewpoint: { position: [1.016, -0.34, 3.859], lookAt: [1.525, -0.6, 5.793] },
            coordinateStatus: 'verified'
        },
        {
            id: 'main-entrance',
            name: 'Main entrance',
            category: 'Entrance',
            description: 'Wooden double door at the back of the hall, next to the control room window.',
            keywords: ['entrance', 'entry', 'main door', 'door', 'darwaza', 'gate', 'way in', 'exit'],
            radius: 0.8,
            photo: '/images/places/sac-auditorium/main-entrance.jpg',
            viewerPosition: [0.273, 0, -6.091],
            floorMapPosition: [0.5546, -0.0137],
            viewpoint: { position: [0.184, 0.411, -4.131], lookAt: [0.273, 0, -6.091] },
            coordinateStatus: 'verified'
        },
        {
            id: 'back-exit',
            name: 'Back exit door',
            category: 'Exit',
            description: 'Wooden double door in the back left corner of the hall (facing the stage), under a green exit sign.',
            keywords: ['exit', 'door', 'darwaza', 'way out', 'emergency exit', 'back door', 'bahar'],
            radius: 0.6,
            photo: '/images/places/sac-auditorium/back-exit.jpg',
            viewerPosition: [5.656, 0.1, -2.466],
            floorMapPosition: [0.9597, 0.2341],
            viewpoint: { position: [3.823, 0.38, -1.667], lookAt: [5.656, 0.1, -2.466] },
            coordinateStatus: 'verified'
        },
        {
            id: 'control-room',
            name: 'Control room window',
            category: 'Projector',
            description: 'The window of the sound and projection booth, in the back wall above the last rows.',
            keywords: ['control room', 'sound booth', 'projection room', 'av room', 'projector', 'booth', 'window'],
            radius: 0.8,
            photo: '/images/places/sac-auditorium/control-room.jpg',
            viewerPosition: [2.796, 0.631, -4.272],
            floorMapPosition: [0.7445, 0.1107],
            viewpoint: { position: [1.701, 0.399, -2.599], lookAt: [2.796, 0.631, -4.272] },
            coordinateStatus: 'verified'
        },
        {
            id: 'front-row',
            name: 'Front row',
            category: 'Seating',
            description: 'The first row of seats, closest to the stage.',
            keywords: ['seats', 'seat', 'kursi', 'chairs', 'front', 'first row', 'row a'],
            radius: 1,
            photo: '/images/places/sac-auditorium/front-row.jpg',
            viewerPosition: [-1.25, -1.1, 2.05],
            floorMapPosition: [0.44, 0.5429],
            viewpoint: { position: [-0.136, -0.07, 0.229], lookAt: [-1.25, -1.1, 2.05] },
            coordinateStatus: 'verified'
        },
        {
            id: 'centre-seats',
            name: 'Centre seats',
            category: 'Seating',
            description: 'Middle rows with a straight view of the stage.',
            keywords: ['seats', 'seat', 'kursi', 'chairs', 'middle', 'best view', 'centre', 'center'],
            radius: 1,
            photo: '/images/places/sac-auditorium/centre-seats.jpg',
            viewerPosition: [0.34, -0.85, -0.49],
            floorMapPosition: [0.5596, 0.3692],
            viewpoint: { position: [-0.896, -0.206, 1.269], lookAt: [0.34, -0.85, -0.49] },
            coordinateStatus: 'verified'
        },
        {
            id: 'back-row',
            name: 'Back row',
            category: 'Seating',
            description: 'The last and highest row of seats, in front of the control room.',
            keywords: ['seats', 'seat', 'kursi', 'chairs', 'last row', 'back'],
            radius: 1,
            photo: '/images/places/sac-auditorium/back-row.jpg',
            viewerPosition: [1.83, -0.55, -2.86],
            floorMapPosition: [0.6718, 0.2072],
            viewpoint: { position: [0.704, 0.15, -1.091], lookAt: [1.83, -0.55, -2.86] },
            coordinateStatus: 'verified'
        },
        {
            id: 'extinguisher-right',
            name: 'Fire extinguisher · right wall',
            category: 'Fire safety',
            description: 'Red fire extinguisher on the right side wall (facing the stage), beside the seat rows.',
            keywords: ['fire', 'aag', 'extinguisher', 'safety', 'emergency'],
            radius: 0.35,
            photo: '/images/places/sac-auditorium/extinguisher-right.jpg',
            viewerPosition: [-3.781, -0.936, -2.369],
            floorMapPosition: [0.2495, 0.2408],
            viewpoint: { position: [-2.086, 0.04, -1.307], lookAt: [-3.781, -0.936, -2.369] },
            coordinateStatus: 'verified'
        },
        {
            id: 'extinguisher-left',
            name: 'Fire extinguisher · left wall',
            category: 'Fire safety',
            description: 'Powder fire extinguisher on the left side wall near the front, by the floor light.',
            keywords: ['fire', 'aag', 'extinguisher', 'safety', 'emergency'],
            radius: 0.35,
            photo: '/images/places/sac-auditorium/extinguisher-left.jpg',
            viewerPosition: [3.303, -1.115, 2.466],
            floorMapPosition: [0.7826, 0.5713],
            viewpoint: { position: [1.7, -0.06, 1.269], lookAt: [3.303, -1.115, 2.466] },
            coordinateStatus: 'verified'
        }
    ],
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
