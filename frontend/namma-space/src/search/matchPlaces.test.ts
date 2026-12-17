import { describe, expect, it } from 'vitest';

import auditorium from '../../public/scenes/auditorium/scene.json?raw';
import type { VenuePoi } from '../types/scene';

import { matchPlaces, pickSpokenPlace } from './matchPlaces';

const { pois } = JSON.parse(auditorium) as { pois: VenuePoi[] };
const found = (query: string) => matchPlaces(query, pois).map((poi) => poi.name);

describe('matchPlaces', () => {
    it('lists every place for an empty query', () => {
        expect(found('  ')).toHaveLength(pois.length);
    });

    it('puts the closest name first and matches half-typed words', () => {
        expect(found('stage')[0]).toBe('Stage');
        expect(found('contr')[0]).toBe('Control room window');
    });

    it('finds nothing for unknown words', () => {
        expect(found('swimming pool')).toEqual([]);
    });
});

describe('pickSpokenPlace', () => {
    it.each([
        ['Take me to the stage.', 'Stage'],
        ['where are the stage steps', 'Stage steps'],
        ['main entrance', 'Main entrance'],
        ['Where is the control room?', 'Control room window'],
        ['manch kahan hai', 'Stage'],
        ['show me the back exit door', 'Back exit door'],
        ['front row', 'Front row'],
        ['stage speekers', 'Stage speakers']
    ])('understands "%s"', (phrase, name) => {
        expect(pickSpokenPlace([phrase], pois)).toMatchObject({ poi: { name }, certain: true });
    });

    it.each(['fire extinguisher', 'exit', 'way out', 'seats', 'where is the door'])('shows the first of several places for "%s"', (phrase) => {
        expect(found(phrase).length).toBeGreaterThan(1);
        expect(pickSpokenPlace([phrase], pois)).toMatchObject({ poi: { name: found(phrase)[0] }, certain: false });
    });

    it('falls back to a later guess when the first names no place', () => {
        expect(pickSpokenPlace(['frunt roe', 'front row'], pois)).toMatchObject({ transcript: 'front row', poi: { name: 'Front row' } });
    });

    it('keeps the first guess when nothing matches', () => {
        expect(pickSpokenPlace(['swimming pool', 'swimming pole'], pois)).toEqual({ transcript: 'swimming pool', poi: null, certain: false });
    });
});
