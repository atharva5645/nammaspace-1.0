import { describe, expect, it } from 'vitest';

import type { Vec3Tuple } from '../types/scene';

import { createRouteProgress, projectPath, projectPoint } from './screenPath';
import type { ScreenView } from './screenPath';

/** A camera at the origin, 1 above the floor, looking along -z into a 200 x 100 picture. */
const view: ScreenView = {
    eye: [0, 1, 0],
    forward: [0, 0, -1],
    project: ([x, y, z]) => ({ x: 100 + (x / -z) * 100, y: 50 - ((y - 1) / -z) * 100 }),
    width: 200,
    height: 100
};

describe('projectPath', () => {
    it('keeps a line in view in one piece', () => {
        const pieces = projectPath([[0, 0, -2], [1, 0, -4], [1, 0, -8]], view);
        expect(pieces).toHaveLength(1);
        expect(pieces[0]).toHaveLength(3);
    });

    it('draws nothing for a line behind the camera', () => {
        expect(projectPath([[0, 0, 2], [1, 0, 4]], view)).toEqual([]);
    });

    it('cuts a line that passes the camera, on the near side', () => {
        const [piece, ...others] = projectPath([[0, 0, 5], [0, 0, -5]], view);
        expect(others).toEqual([]);
        // Comes up from below the picture instead of down from the top
        expect(piece[0].x).toBeCloseTo(100);
        expect(piece[0].y).toBeCloseTo(140);
        expect(piece[1].y).toBeCloseTo(70);
        const [back] = projectPath([[0, 0, -5], [0, 0, 5]], view);
        expect(back[1].y).toBeCloseTo(140);
    });

    it('does not join the parts on either side of a stretch behind the camera', () => {
        expect(projectPath([[-1, 0, -3], [-1, 0, 3], [1, 0, 3], [1, 0, -3]], view)).toHaveLength(2);
    });
});

describe('projectPoint', () => {
    it('hides points behind the camera and off the picture', () => {
        expect(projectPoint([0, 0, -2], view)).toEqual({ x: 100, y: 100 });
        expect(projectPoint([0, 0, 2], view)).toBeNull();
        expect(projectPoint([50, 0, -2], view)).toBeNull();
    });
});

describe('createRouteProgress', () => {
    const route: Vec3Tuple[] = [[0, 0, 0], [4, 0, 0], [4, 0, 1], [0, 0, 1]];

    it('drops the part already walked', () => {
        const ahead = createRouteProgress(route);
        expect(ahead([0, 1.5, 0])).toEqual(route);
        expect(ahead([2, 1.5, 0])).toEqual([[2, 0, 0], ...route.slice(1)]);
        expect(ahead([4, 1.5, 0.5])).toEqual([[4, 0, 0.5], [4, 0, 1], [0, 0, 1]]);
        expect(ahead([1, 1.5, 1])).toEqual([[1, 0, 1], [0, 0, 1]]);
    });

    it('does not jump to a later leg that runs close by', () => {
        expect(createRouteProgress(route)([1, 1.5, 0.6])[1]).toEqual([4, 0, 0]);
    });
});
