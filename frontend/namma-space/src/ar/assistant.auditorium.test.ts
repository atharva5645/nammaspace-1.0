import { describe, expect, it } from 'vitest';

// The auditorium exactly as it is published, so the answers are checked against the real places
import publishedScene from '../../public/scenes/auditorium/scene.json';
import publishedWalkable from '../../public/scenes/auditorium/walkable.json';
import { WalkableGrid } from '../navigation/walkableGrid';
import type { WalkableMapFile } from '../navigation/walkableGrid';
import type { SceneConfig, Vec3Tuple } from '../types/scene';

import { answerLocally } from './assistant';
import type { Surroundings } from './assistant';
import { arPlaces } from './places';

const scene = publishedScene as unknown as SceneConfig;
const grid = new WalkableGrid(publishedWalkable as unknown as WalkableMapFile);
const places = arPlaces(scene, grid);

/** Standing in the centre seats, facing the stage. */
const CENTRE: Vec3Tuple = [0.34, 0.562, -0.49];
const at = (position: Vec3Tuple | null = CENTRE): Surroundings => ({ places, grid, position, heading: Math.PI });

const idFor = (question: string, from?: Vec3Tuple | null) =>
    answerLocally(question, from === undefined ? at() : at(from))?.place?.poi.id ?? null;

describe('answering real questions about the auditorium', () => {
    it('has the published places to answer from', () => {
        expect(places.length).toBeGreaterThanOrEqual(10);
        expect(places.map(({ poi }) => poi.id)).toContain('sd-stage');
    });

    it('takes someone to a place they name', () => {
        expect(idFor('take me to the stage')).toBe('sd-stage');
        expect(idFor('how do I get to the control room')).toBe('sd-control-room');
        expect(idFor('go to the front row')).toBe('sd-front-row');
    });

    it('finds the nearest of a kind rather than the first listed', () => {
        const exits = ['sd-side-exit', 'sd-back-exit', 'sd-main-entrance'];
        expect(exits).toContain(idFor('where is the nearest exit'));
        // From the stage the side exit is the closest way out; from the back row it is not
        expect(idFor('nearest exit', [-3.92, 0.192, 5.71])).toBe('sd-side-exit');
    });

    it('understands what someone needs without the place name', () => {
        expect(idFor('I need a fire extinguisher')).toMatch(/^sd-extinguisher-/);
        expect(idFor('where can I sit')).toMatch(/^sd-(front-row|centre-seats|back-row)$/);
        expect(idFor('I need to get out')).not.toBeNull();
    });

    it('answers how far and which way without being asked for a route', () => {
        expect(answerLocally('how far is the stage', at())?.text).toMatch(/\d+ m away/);
        expect(answerLocally('which way is the main entrance', at())?.text)
            .toMatch(/in front of you|behind you|on your (left|right)/);
    });

    it('describes what is nearby from where the visitor stands', () => {
        const answer = answerLocally('what is around me', at());
        expect(answer?.place).toBeNull();
        expect(answer?.text).toMatch(/^Near you: /);
    });

    it('leaves questions that are not about this space to the caller', () => {
        expect(answerLocally('who is speaking tonight', at())).toBeNull();
    });
});
