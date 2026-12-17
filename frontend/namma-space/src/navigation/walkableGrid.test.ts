import { describe, expect, it } from 'vitest';
import type { Vec3Tuple } from '../types/scene';
import { WalkableGrid, type WalkableMapFile } from './walkableGrid';

/** '.' is walkable, '#' is not. One character is a 1 x 1 unit cell, starting at x = z = 0. */
function grid(rows: string[], floor: [number, number, number] = [0, 0, 0], unitsPerMetre = 2) {
    const cells = rows.join('');
    const bytes = new Uint8Array(Math.ceil(cells.length / 8));
    [...cells].forEach((cell, i) => { if (cell === '.') bytes[i >> 3] |= 128 >> (i & 7); });
    return new WalkableGrid({
        version: 1, origin: [0, 0], cell: 1, cols: rows[0].length, rows: rows.length, floor,
        unitsPerMetre, walkable: btoa(String.fromCharCode(...bytes))
    });
}

const room = grid([
    '###########',
    '#....#....#',
    '#....#....#',
    '#....#....#',
    '#.........#',
    '###########'
]);

describe('WalkableGrid', () => {
    it('reads cells and area', () => {
        expect(room.isWalkable(1.5, 1.5)).toBe(true);
        expect(room.isWalkable(5.5, 1.5)).toBe(false);
        expect(room.isWalkable(-3, 99)).toBe(false);
        expect(room.areaM2).toBeCloseTo(33 / 4);
    });

    it('routes around a wall without crossing it', () => {
        const route = room.route([1.5, 1.6, 1.5], [9.5, 0, 1.5])!;
        expect(route.points[0]).toEqual([1.5, 0, 1.5]);
        expect(route.points.at(-1)).toEqual([9.5, 0, 1.5]);
        for (let i = 1; i < route.points.length; i++) {
            const [a, b] = [route.points[i - 1], route.points[i]];
            expect(room.isLineOpen(a[0], a[2], b[0], b[2])).toBe(true);
        }
        expect(route.metres).toBeGreaterThan(4);
    });

    it('leads to the nearest floor for targets on furniture, but not far-off ones', () => {
        expect(room.route([1.5, 0, 1.5], [5.5, 0, 1.5])).not.toBeNull();
        expect(room.route([1.5, 0, 1.5], [60, 0, 1.5])).toBeNull();
    });

    it('reports no route between separate areas', () => {
        expect(grid(['..#..', '..#..']).route([0.5, 0, 0.5], [4.5, 0, 0.5])).toBeNull();
    });

    it('takes the aisle instead of a gap too narrow for a person', () => {
        // Cells of 10 cm: a gap of 20 cm on the straight line, and an aisle of 60 cm on the right
        const hall = [...Array(8).fill('.'.repeat(30)), `${'#'.repeat(10)}..${'#'.repeat(12)}......`, ...Array(8).fill('.'.repeat(30))];
        const aisle = grid(hall, [0, 0, 0], 10).route([10.5, 0, 2.5], [10.5, 0, 14.5])!;
        expect(Math.max(...aisle.points.map(([x]) => x))).toBeGreaterThan(24);
        // Without the aisle, the gap is still better than no route at all
        hall[8] = `${'#'.repeat(10)}..${'#'.repeat(18)}`;
        expect(grid(hall, [0, 0, 0], 10).route([10.5, 0, 2.5], [10.5, 0, 14.5])).not.toBeNull();
    });

    it('slides along walls and never steps through them', () => {
        expect(room.slide(4.5, 2, 5.5, 2.5)).toEqual([4.5, 2.5]);
        expect(room.slide(4.5, 2, 6.5, 2)).toEqual([4.5, 2]);
        expect(room.slide(0.5, 2, 1.5, 2)).toEqual([1.5, 2]);
    });

    it('finds the floor point under a view ray on a sloped floor', () => {
        const sloped = grid(['....', '....'], [0.1, 0, 1]);
        const hit = sloped.floorHit([0, 3, 0], [1, -1, 0] as Vec3Tuple)!;
        expect(hit[1]).toBeCloseTo(sloped.floorY(hit[0], hit[2]));
        expect(sloped.floorHit([0, 3, 0], [1, 1, 0])).toBeNull();
    });

    it('follows steps: ramps over small ones, keeps big ones sharp', () => {
        const heights = new Int16Array([0, 20, 40, 200]); // a row of 0, 0.2, 0.4 and 2.0 units
        const steps = new WalkableGrid({
            version: 1, origin: [0, 0], cell: 1, cols: 4, rows: 1, floor: [0, 0, 0], unitsPerMetre: 1, walkable: btoa('\xf0'),
            levels: { cell: 1, cols: 4, rows: 1, heights: btoa(String.fromCharCode(...new Uint8Array(heights.buffer))) }
        });
        expect(steps.hasLevels).toBe(true);
        expect(steps.floorY(1, 0.5)).toBeCloseTo(0.1);
        expect(steps.floorY(2.9, 0.5)).toBeCloseTo(0.4);
        expect(steps.floorY(3.1, 0.5)).toBeCloseTo(2);
        const hit = steps.floorHit([0.5, 3, 0.5], [0.8, -0.6, 0])!;
        expect(hit[1]).toBeCloseTo(2, 1);
        expect(hit[0]).toBeLessThan(3.2);
        expect(steps.route([0.5, 0, 0.5], [3.5, 0, 0.5])!.points.at(-1)![1]).toBeCloseTo(2);
    });

    it('keeps the eyes above the floor and below the ceiling and anything hanging from it', () => {
        const overhead = new Int16Array([300, 300, 200, 200]); // 3 units high, then a beam at 2
        const hall = new WalkableGrid({
            version: 1, origin: [0, 0], cell: 1, cols: 4, rows: 1, floor: [0, 0, 0], unitsPerMetre: 1, walkable: btoa('\xf0'),
            ceiling: { cell: 1, cols: 4, rows: 1, heights: btoa(String.fromCharCode(...new Uint8Array(overhead.buffer))) }
        });
        expect(hall.eyeRange(0.5, 0.5)[0]).toBeCloseTo(0.95);
        expect(hall.eyeRange(0.5, 0.5)[1]).toBeCloseTo(2.8);
        expect(hall.eyeRange(3.5, 0.5)[1]).toBeCloseTo(1.8);
        expect(hall.eyeRange(-50, 99)[1]).toBeCloseTo(2.8); // beyond the map: the closest height
        expect(room.eyeRange(1.5, 1.5)).toEqual([1.9, Infinity]); // no ceiling in the file
    });

    it('rejects damaged files', () => {
        expect(() => new WalkableGrid({ version: 1, origin: [0, 0], cell: 1, cols: 99, rows: 99, floor: [0, 0, 0], unitsPerMetre: 1, walkable: 'AA==' })).toThrow();
    });
});

const published = import.meta.glob<WalkableMapFile>('/public/scenes/*/walkable.json', { eager: true, import: 'default' });
describe.each(Object.entries(published))('%s', (_path, file) => {
    it('loads and has room to walk', () => {
        expect(new WalkableGrid(file).areaM2).toBeGreaterThan(2);
    });
});
