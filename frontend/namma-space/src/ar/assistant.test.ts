import { describe, expect, it } from 'vitest';

import type { WalkableGrid } from '../navigation/walkableGrid';
import type { Vec3Tuple, VenuePoi } from '../types/scene';

import { answerLocally } from './assistant';
import type { Surroundings } from './assistant';
import type { ArPlace } from './places';

const poi = (id: string, name: string, category: string): VenuePoi => ({
    id, name, category, viewerPosition: [0, 0, 0], floorMapPosition: null, viewpoint: null, coordinateStatus: 'verified'
});

const place = (id: string, name: string, category: string, at: Vec3Tuple): ArPlace =>
    ({ poi: poi(id, name, category), position: at, standing: at });

const PLACES = [
    place('stage', 'Stage', 'Stage', [0, 0, 10]),
    place('side-exit', 'Side exit door', 'Exit', [3, 0, 2]),
    place('back-exit', 'Back exit door', 'Exit', [0, 0, -20]),
    place('front-row', 'Front row', 'Seating', [0, 0, 6]),
    place('extinguisher', 'Fire extinguisher', 'Fire safety', [-4, 0, 0])
];

/** Straight-line distances, one unit to the metre, which is all the answers need. */
const grid = { unitsPerMetre: 1, route: () => null } as unknown as WalkableGrid;

/** Someone at the origin facing +z, so the stage is in front and the extinguisher is to the left. */
const at = (position: Vec3Tuple | null = [0, 0, 0]): Surroundings => ({ places: PLACES, grid, position, heading: 0 });

describe('answerLocally', () => {
    it('guides to a place asked for by name', () => {
        const answer = answerLocally('take me to the stage', at());
        expect(answer?.place?.poi.id).toBe('stage');
        expect(answer?.navigate).toBe(true);
        expect(answer?.text).toContain('10 m');
    });

    it('picks the closest when asked for the nearest of a kind', () => {
        expect(answerLocally('where is the nearest exit', at())?.place?.poi.id).toBe('side-exit');
    });

    it('understands a kind of place by a word that is in no name', () => {
        expect(answerLocally('I need to get out', at())?.place?.poi.id).toBe('side-exit');
        expect(answerLocally('somewhere to sit', at())?.place?.poi.id).toBe('front-row');
    });

    it('answers how far without being asked for a route', () => {
        const answer = answerLocally('how far is the stage', at());
        expect(answer?.text).toMatch(/about 10 m away, in front of you/);
    });

    it('answers which way a place is', () => {
        // Facing +z, a place at -x is on the right; see describeSide in arMath
        expect(answerLocally('which way is the fire extinguisher', at())?.text).toContain('on your right');
    });

    it('lists what is nearby, closest first', () => {
        const answer = answerLocally('what is around me', at());
        expect(answer?.place).toBeNull();
        expect(answer!.text.indexOf('side exit door')).toBeLessThan(answer!.text.indexOf('front row'));
        // The stage is the fourth-closest, so it is left out of a short list
        expect(answer!.text).not.toContain('stage');
    });

    it('still names the place before the camera has found the visitor', () => {
        const answer = answerLocally('take me to the stage', at(null));
        expect(answer?.place?.poi.id).toBe('stage');
        expect(answer?.text).toContain('as soon as the camera');
    });

    it('gives nothing back for a question that is not about this space', () => {
        expect(answerLocally('what is the weather tomorrow', at())).toBeNull();
        expect(answerLocally('', at())).toBeNull();
    });
});
