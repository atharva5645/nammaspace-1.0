import { describe, expect, it } from 'vitest';

import type { Vec3Tuple } from '../types/scene';

import { PoseFilter } from './poseFilter';
import type { CameraPose } from './poseFilter';

const pose = (position: Vec3Tuple, forward: Vec3Tuple = [0, 0, 1]): CameraPose =>
    ({ position, forward, up: [0, 1, 0], fov: 60 });

const distance = (a: Vec3Tuple, b: Vec3Tuple) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Someone walking straight at `speed` metres a second, fixed every `gap` seconds. */
function walk(filter: PoseFilter, { speed, gap, until, latency = 0.09 }:
{ speed: number; gap: number; until: number; latency?: number }) {
    for (let taken = 0; taken <= until; taken += gap) {
        filter.measure(pose([0, 0, speed * taken]), taken, taken + latency);
    }
}

describe('PoseFilter', () => {
    it('has nothing to draw until the camera is first found', () => {
        const filter = new PoseFilter();
        expect(filter.sample(0)).toBeNull();
        filter.measure(pose([1, 0, 2]), 0, 0.09);
        expect(filter.sample(0.09)?.pose.position).toBeDefined();
    });

    it('draws where the camera is now, not where the late fix said it was', () => {
        const filter = new PoseFilter();
        walk(filter, { speed: 1.4, gap: 0.12, until: 2.4 });
        // The last fix describes 2.4 s and arrives at 2.49 s, by which time 0.09 s more was walked
        const drawn = filter.sample(2.49)!.pose.position;
        expect(drawn[2]).toBeGreaterThan(1.4 * 2.4);
        expect(Math.abs(drawn[2] - 1.4 * 2.49)).toBeLessThan(0.25);
    });

    it('moves every frame between fixes instead of stepping', () => {
        const filter = new PoseFilter();
        walk(filter, { speed: 1.4, gap: 0.14, until: 2.0 });
        const frames = [2.09, 2.1, 2.11, 2.12].map((t) => filter.sample(t)!.pose.position[2]);
        for (let i = 1; i < frames.length; i++) expect(frames[i]).toBeGreaterThan(frames[i - 1]);
        // No frame-to-frame jump: 10 ms of walking is about 14 mm
        for (let i = 1; i < frames.length; i++) expect(frames[i] - frames[i - 1]).toBeLessThan(0.05);
    });

    it('coasts through a missed fix without the view blinking out', () => {
        const filter = new PoseFilter();
        walk(filter, { speed: 1.2, gap: 0.12, until: 1.8 });
        const atGap = filter.sample(2.1)!;
        expect(atGap.pose.position[2]).toBeGreaterThan(0);
        expect(filter.sample(2.6)).not.toBeNull();
        expect(filter.sample(2.6)!.coasting).toBe(true);
    });

    it('gives up only once the camera has been gone for a while', () => {
        const filter = new PoseFilter();
        filter.measure(pose([0, 0, 0]), 0, 0.05);
        expect(filter.sample(1.5)).not.toBeNull();
        expect(filter.sample(2.6)).toBeNull();
    });

    it('ignores a single wild fix but accepts a real move after a second agrees', () => {
        const filter = new PoseFilter();
        walk(filter, { speed: 0, gap: 0.12, until: 1.2 });
        const settled = filter.sample(1.29)!.pose.position;

        filter.measure(pose([0, 0, 40]), 1.32, 1.41);
        expect(distance(filter.sample(1.41)!.pose.position, settled)).toBeLessThan(1);

        filter.measure(pose([0, 0, 40.1]), 1.44, 1.53);
        expect(filter.sample(1.53)!.pose.position[2]).toBeGreaterThan(30);
    });

    it('never flies off when fixes stop arriving', () => {
        const filter = new PoseFilter();
        walk(filter, { speed: 2.0, gap: 0.1, until: 1.0 });
        const held = filter.sample(1.6)!.pose.position;
        const later = filter.sample(1.9)!.pose.position;
        // Coasting ends well before the camera is declared lost, so the view settles rather than drifts
        expect(distance(held, later)).toBeLessThan(0.01);
    });

    it('turns smoothly and keeps up square to forward', () => {
        const filter = new PoseFilter();
        for (let taken = 0; taken <= 1.2; taken += 0.1) {
            const angle = taken * 0.9;
            filter.measure(pose([0, 0, 0], [Math.sin(angle), 0, Math.cos(angle)]), taken, taken + 0.05);
        }
        const { forward, up } = filter.sample(1.25)!.pose;
        expect(Math.hypot(...forward)).toBeCloseTo(1, 5);
        expect(forward[0] * up[0] + forward[1] * up[1] + forward[2] * up[2]).toBeCloseTo(0, 5);
        expect(forward[0]).toBeGreaterThan(0.6);
    });

    it('drops an answer that arrives out of order', () => {
        const filter = new PoseFilter();
        walk(filter, { speed: 1, gap: 0.12, until: 1.2 });
        const before = filter.sample(1.29)!.pose.position[2];
        filter.measure(pose([0, 0, 0.2]), 0.3, 1.3);
        expect(filter.sample(1.3)!.pose.position[2]).toBeCloseTo(before, 1);
    });
});
