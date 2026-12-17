import { describe, expect, it } from 'vitest';

import { WalkableGrid  } from '../navigation/walkableGrid';
import type { WalkableMapFile } from '../navigation/walkableGrid';
import type { SceneConfig, Vec3Tuple } from '../types/scene';

import {
    alignFromSighting, arrowPoints, describeSide, deviceQuaternion, flatDistance, guide, headingOf, phoneHeading, phoneToScene, pointAhead,
    routeProgress, sceneToPhone, simplifyRoute, StepDetector, walkSteps, wrapAngle
} from './arMath';
import { arPlaces, landmarksFrom, supportsAr } from './places';

const close = (actual: Vec3Tuple, expected: Vec3Tuple) => expected.forEach((value, axis) => expect(actual[axis]).toBeCloseTo(value, 5));

/** Rotates a vector by a quaternion x, y, z, w. */
function rotate([x, y, z, w]: [number, number, number, number], v: Vec3Tuple): Vec3Tuple {
    const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
    return [
        v[0] + w * t[0] + y * t[2] - z * t[1],
        v[1] + w * t[1] + z * t[0] - x * t[2],
        v[2] + w * t[2] + x * t[1] - y * t[0]
    ];
}

/** An open 10 x 10 m floor with a wall at x = 5 that has a gap at z > 8. One unit is 1 / `unitsPerMetre` m. */
function room(unitsPerMetre = 1): WalkableGrid {
    const size = 100;
    const bytes = new Uint8Array(Math.ceil((size * size) / 8));
    for (let i = 0; i < size * size; i++) {
        const wall = i % size >= 49 && i % size <= 50 && Math.floor(i / size) < 80;
        if (!wall) bytes[i >> 3] |= 128 >> (i & 7);
    }
    return new WalkableGrid({
        version: 1, origin: [0, 0], cell: 0.1 * unitsPerMetre, cols: size, rows: size, floor: [0, 0, 0],
        unitsPerMetre, walkable: btoa(String.fromCharCode(...bytes))
    });
}

describe('alignment', () => {
    const sighting = { standing: [4, 1, 6] as Vec3Tuple, landmark: [10, 3, 6] as Vec3Tuple, phoneFloor: [0.5, 0, -0.2] as Vec3Tuple, heading: headingOf([0, 0, -1]), unitsPerMetre: 2 };
    const alignment = alignFromSighting(sighting)!;

    it('puts the phone where the person stands, facing the landmark', () => {
        close(phoneToScene(alignment, sighting.phoneFloor), sighting.standing);
        // One metre forward for the phone is two units towards the landmark, and up stays up
        close(phoneToScene(alignment, [0.5, 0, -1.2]), [6, 1, 6]);
        close(phoneToScene(alignment, [0.5, 1, -0.2]), [4, 3, 6]);
        expect(wrapAngle(sighting.heading + alignment.yaw)).toBeCloseTo(headingOf([1, 0, 0]));
    });

    it('does not mirror the room: what is to the right stays right', () => {
        // Facing -Z the phone's right is +X; facing +X in the scene, right is +Z
        close(phoneToScene(alignment, [1.5, 0, -0.2]), [4, 1, 8]);
    });

    it('converts back', () => {
        const point: Vec3Tuple = [1.3, 2.2, -7];
        close(phoneToScene(alignment, sceneToPhone(alignment, point)), point);
    });

    it('refuses a landmark right next to the person', () => {
        expect(alignFromSighting({ ...sighting, landmark: [4.2, 1, 6] })).toBeNull();
    });
});

describe('phone direction', () => {
    const look = (alpha: number, beta: number, gamma: number, angle = 0) => rotate(deviceQuaternion(alpha, beta, gamma, angle), [0, 0, -1]);

    it('reads the sensors the way browsers define them', () => {
        close(look(0, 0, 0), [0, -1, 0]); // flat on a table, the camera looks down
        close(look(0, 90, 0), [0, 0, -1]); // upright
        close(look(90, 90, 0), [-1, 0, 0]); // turned a quarter to the left
        const up = rotate(deviceQuaternion(0, 90, 0, 0), [0, 1, 0]);
        close(up, [0, 1, 0]);
    });

    it('keeps the direction when the screen turns to landscape', () => {
        const portrait = look(30, 80, 0), landscape = look(30, 80, 0, 90);
        close(landscape, portrait);
    });

    it('has a heading even when the phone points at the floor', () => {
        const q = deviceQuaternion(0, 5, 0, 0);
        const heading = phoneHeading(rotate(q, [0, 0, -1]), rotate(q, [0, 1, 0]));
        expect(Math.abs(wrapAngle(heading - headingOf([0, 0, -1])))).toBeLessThan(1e-6);
    });
});

describe('guidance', () => {
    // 4 m towards +Z, then 3 m towards -X, which is a right turn
    const route: Vec3Tuple[] = [[0, 0, 0], [0, 0, 4], [-3, 0, 4]];
    const at = (position: Vec3Tuple, facing: Vec3Tuple, unit = 1) => guide(route, routeProgress(route, position), position, headingOf(facing), unit);

    it('announces the next turn and the distance left', () => {
        expect(at([0, 0, 0], [0, 0, 1])).toMatchObject({ kind: 'straight', text: 'Go straight 4 m, then turn right', metres: 7 });
        expect(at([-1, 0, 4], [-1, 0, 0])).toMatchObject({ kind: 'straight', text: 'Go straight 2 m' });
        expect(at([0, 0, 0], [0, 0, 1], 2).metres).toBeCloseTo(3.5);
    });

    it('says which way to turn', () => {
        expect(at([0, 0, 0], [0, 0, -1]).kind).toBe('turn-around');
        // Facing +X in a right-handed, Y-up room, +Z is to the right
        expect(at([0, 0, 0], [1, 0, 0])).toMatchObject({ kind: 'right' });
        expect(at([0, 0, 0], [1, 0, 0]).bearing).toBeCloseTo(90);
        expect(at([0, 0, 0], [-1, 0, 0])).toMatchObject({ kind: 'left' });
    });

    it('notices arriving, and being off the route', () => {
        expect(at([-2.5, 0, 4.2], [-1, 0, 0]).kind).toBe('arrived');
        expect(routeProgress(route, [2, 0, 2]).offRoute).toBeCloseTo(2);
    });

    it('is done within a couple of metres of the place, and says so', () => {
        // The end of this route is [-3, 0, 4], so these stand 1.5 m and 2.5 m short of it
        expect(at([-1.5, 0, 4], [-1, 0, 0])).toMatchObject({ kind: 'arrived', text: 'You have reached your destination' });
        expect(at([-0.5, 0, 4], [-1, 0, 0]).kind).not.toBe('arrived');
        // Arriving is two real metres away, not two numbers: in half-metre units the same spot is 3 m off
        expect(at([-1.5, 0, 4], [-1, 0, 0], 0.5).kind).not.toBe('arrived');
        expect(at([-1.5, 0, 4], [-1, 0, 0], 1.5).kind).toBe('arrived');
    });

    it('drops kinks from map noise but keeps real corners', () => {
        const noisy: Vec3Tuple[] = [[0, 0, 0], [0, 0, 2], [0.1, 0, 2], [0.1, 0, 4], [-3, 0, 4]];
        expect(simplifyRoute(noisy, 0.25)).toEqual([[0, 0, 0], [0.1, 0, 4], [-3, 0, 4]]);
    });

    it('says where the place is on arrival', () => {
        expect(describeSide([0, 0, 0], headingOf([0, 0, 1]), [-2, 0, 0])).toBe('on your right');
        expect(describeSide([0, 0, 0], headingOf([0, 0, 1]), [0, 0, 2])).toBe('in front of you');
        expect(describeSide([0, 0, 0], headingOf([0, 0, 1]), [0.1, 0, -2])).toBe('behind you');
    });

    it('keeps arrows on the same floor spots while someone walks', () => {
        const before = arrowPoints(route, routeProgress(route, [0, 0, 0]), 0.7, 9);
        const after = arrowPoints(route, routeProgress(route, [0, 0, 0.3]), 0.7, 9);
        close(after.at(-1)!, before.at(-1)!);
        close(after.at(-5)!, before.at(-5)!);
    });
});

describe('step counting', () => {
    const run = (bounce: (seconds: number) => number, seconds: number) => {
        const detector = new StepDetector();
        let steps = 0;
        for (let ms = 0; ms <= seconds * 1000; ms += 16) steps += detector.add(9.81 + bounce(ms / 1000), ms);
        return steps;
    };

    it('counts a normal walk', () => {
        const steps = run((t) => 2.5 * Math.sin(2 * Math.PI * 1.8 * t), 10);
        expect(steps).toBeGreaterThanOrEqual(17);
        expect(steps).toBeLessThanOrEqual(19);
    });

    it('ignores a still hand and a single bump', () => {
        expect(run((t) => 0.4 * Math.sin(2 * Math.PI * 2 * t), 10)).toBe(0);
        expect(run((t) => (t > 2 && t < 2.1 ? 5 : 0), 6)).toBe(0);
    });

    it('moves forward in metres, whatever the scene scale', () => {
        for (const unit of [1, 2]) {
            const [x, z] = walkSteps(room(unit), [1 * unit, 0, 1 * unit], headingOf([0, 0, 1]), 2, []);
            expect(x / unit).toBeCloseTo(1);
            expect(z / unit).toBeCloseTo(2.3);
        }
    });

    it('stops at walls', () => {
        const [x] = walkSteps(room(), [4, 0, 2], headingOf([1, 0, 0]), 10, []);
        expect(x).toBeGreaterThan(4.7);
        expect(x).toBeLessThan(4.91);
    });

    it('does not get stuck on map noise next to the route', () => {
        // The wall is at x = 4.9, right in the way, but the route passes there
        const [x] = walkSteps(room(), [4.5, 0, 2], headingOf([1, 0, 0]), 2, [[4, 0, 2.1], [8, 0, 2.1]]);
        expect(x).toBeCloseTo(5.8);
    });

    it('leaves the route when someone walks another way', () => {
        const [x, z] = walkSteps(room(), [2, 0, 2], headingOf([0, 0, 1]), 2, [[1, 0, 2], [4, 0, 2]]);
        expect([x, z]).toEqual([expect.closeTo(2), expect.closeTo(3.3)]);
    });

    it('arrives in spite of a wrong direction, by easing back onto the route', () => {
        const grid = room();
        const route = grid.route([1, 0, 1], [9, 0, 1])!.points;
        let position: Vec3Tuple = [1, 0, 1];
        for (let i = 0; i < 60 && guide(route, routeProgress(route, position), position, 0, 1).kind !== 'arrived'; i++) {
            const progress = routeProgress(route, position);
            const ahead = arrowPoints(route, progress, 0.5, 9)[1] ?? route.at(-1)!;
            const heading = Math.atan2(ahead[0] - progress.point[0], ahead[2] - progress.point[2]) + 0.14; // 8 degrees off
            const [x, z] = walkSteps(grid, position, heading, 1, route);
            position = [x, 0, z];
        }
        expect(guide(route, routeProgress(route, position), position, 0, 1).kind).toBe('arrived');
    });
});

const sceneFiles = import.meta.glob<SceneConfig>('/public/scenes/*/scene.json', { eager: true, import: 'default' });
const mapFiles = import.meta.glob<WalkableMapFile>('/public/scenes/*/walkable.json', { eager: true, import: 'default' });
const arScenes = Object.entries(sceneFiles).filter(([path, scene]) => supportsAr(scene) && mapFiles[path.replace('scene.json', 'walkable.json')]);

describe.each(arScenes)('%s', (path, scene) => {
    const grid = new WalkableGrid(mapFiles[path.replace('scene.json', 'walkable.json')]);
    const places = arPlaces(scene, grid);

    it('can start from and lead to every place', () => {
        expect(places.length).toBe(scene.pois!.length);
        for (const start of places) {
            expect(landmarksFrom(places, start, grid).length, `landmarks from ${start.poi.name}`).toBeGreaterThan(0);
            for (const end of places) {
                expect(grid.route(start.standing, end.position), `${start.poi.name} to ${end.poi.name}`).not.toBeNull();
            }
        }
    }, 30000);
});

describe('carrying the walk on without a fix', () => {
    // 6 m towards +Z, then 4 m towards -X
    const route: Vec3Tuple[] = [[0, 0, 0], [0, 0, 6], [-4, 0, 6]];

    it('reaches the end at a walking pace, and says so', () => {
        const pace = 1.1, step = 1 / 60;
        let at: Vec3Tuple = [0, 0, 0];
        let said = '';
        // A fix lapses and the walk is carried along the route, a frame at a time, for 20 seconds
        for (let i = 0; i < 20 * 60; i++) {
            at = pointAhead(route, routeProgress(route, at), pace * step);
            const next = guide(route, routeProgress(route, at), at, headingOf([-1, 0, 0]), 1);
            if (next.kind === 'arrived') { said = next.text; break; }
        }
        expect(said).toBe('You have reached your destination');
        // 10 m of route, arriving 2 m short, at 1.1 m/s: about 7 seconds of walking, not 20
        expect(flatDistance(at, route[route.length - 1])).toBeLessThanOrEqual(2);
    });

    it('does not run past the end of the route', () => {
        const far = pointAhead(route, routeProgress(route, [0, 0, 0]), 1000);
        expect(far).toEqual(route[route.length - 1]);
    });
});
