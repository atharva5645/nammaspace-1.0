import { expect, it } from 'vitest';

import { favouredPois, followFavouredPath, withFavouredPath } from './favouredPaths';
import type { Vec3Tuple, VenuePoi } from '../types/scene';

const detour: Vec3Tuple[] = [[0, 0, 0], [0, 0, 5], [5, 0, 5], [5, 0, 0]];
const none = () => null;

it('keeps the recorded detour instead of cutting across', () => {
    expect(followFavouredPath(detour, [0, 1.6, 0], 1, none)).toEqual([[0, 0, 0], ...detour]);
});

it('joins part-way and connects when the visitor is away from the path', () => {
    const route = followFavouredPath(detour, [-3, 1.6, 5], 1, (from, to) => [[from[0], 0, from[2]], to]);
    expect(route).toEqual([[-3, 0, 5], [0, 0, 5], ...detour.slice(1)]);
});

it('starts a round trip from its first pass', () => {
    const loop: Vec3Tuple[] = [[0.1, 0, 0], [5, 0, 0], [5, 0, 5], [0, 0, 0]];
    expect(followFavouredPath(loop, [0, 1.6, 0], 1, none)).toHaveLength(5);
});

it('replaces a path with the same name and does not duplicate an existing place', () => {
    const path = { id: 'a', name: 'Stage', position: detour[3], points: detour };
    expect(withFavouredPath([path], { ...path, id: 'b', name: ' stage ' }).map((p) => p.id)).toEqual(['b']);
    expect(favouredPois([path], [{ name: 'stage' } as VenuePoi])).toEqual([]);
    expect(favouredPois([path], [])).toHaveLength(1);
});
