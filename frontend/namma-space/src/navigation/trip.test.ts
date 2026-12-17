import { describe, expect, it } from 'vitest';

import type { Vec3Tuple } from '../types/scene';

import { describeTrip } from './trip';

const stage = { name: 'Stage', position: [4, 1, 0] as Vec3Tuple };

describe('describeTrip', () => {
    it('has nowhere to go without a route or a place', () => {
        expect(describeTrip([], null, 1)).toBeNull();
    });

    it('shows a selected place even when no route leads there', () => {
        expect(describeTrip([], stage, 1)).toEqual({ target: [4, 1, 0], label: 'Stage', metres: null });
    });

    it('measures the route along the floor, in metres', () => {
        const trip = describeTrip([[0, 0, 0], [0, 5, 4], [3, 0, 4], [3, 0, 0]], stage, 2);
        expect(trip).toEqual({ target: [3, 0, 0], label: 'Stage', metres: 5.5 });
    });

    it('does not name the selected place when the visitor walks somewhere else', () => {
        expect(describeTrip([[0, 0, 0], [0, 0, 8]], stage, 1)?.label).toBe('Picked spot');
    });

    it('leaves the distance out when the scale is unknown', () => {
        expect(describeTrip([[0, 0, 0], [3, 0, 0]], stage, null)?.metres).toBeNull();
    });
});
