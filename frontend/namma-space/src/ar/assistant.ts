import type { WalkableGrid } from '../navigation/walkableGrid';
import { matchPlaces } from '../search/matchPlaces';
import type { Vec3Tuple } from '../types/scene';

import { describeSide, flatDistance, formatMetres } from './arMath';
import type { ArPlace } from './places';

/** What the assistant knows about the visitor when it answers. */
export type Surroundings = {
    places: ArPlace[];
    grid: WalkableGrid;
    /** Where the visitor stands, in scene units, or null while the camera has not found them yet. */
    position: Vec3Tuple | null;
    /** Which way they face, in radians, in the scene frame. */
    heading: number;
};

export type Answer = {
    /** Shown on screen and read aloud. */
    text: string;
    /** The place the answer is about, when it names one. */
    place: ArPlace | null;
    /** True when the answer should also start guiding there. */
    navigate: boolean;
};

const splitWords = (text: string) => text.toLocaleLowerCase().normalize('NFKC').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** Words that ask for the closest one of something rather than a place by name. */
const NEAREST = new Set(['nearest', 'closest', 'nearby', 'near', 'close', 'paas', 'pass']);
/** Words that ask how far away something is. */
const DISTANCE = new Set(['far', 'distance', 'metres', 'meters', 'away', 'kitni', 'kitna', 'door']);
/** Words that ask which way to look rather than for a route. */
const DIRECTION = new Set(['way', 'direction', 'side', 'facing', 'towards', 'toward']);
/** Words that ask what is in the room around the visitor. */
const AROUND = new Set(['around', 'surroundings', 'beside', 'next']);
/** Words that ask for the whole list of places. */
const EVERYTHING = new Set(['everything', 'all', 'list', 'places', 'options', 'anything']);

/** Words people use for a kind of place that is not part of its name or category. */
const SYNONYMS: { words: string[]; categories: string[] }[] = [
    { words: ['out', 'outside', 'leave', 'escape', 'emergency', 'bahar', 'nikalna'], categories: ['exit', 'entrance'] },
    { words: ['sit', 'seat', 'chair', 'baithna'], categories: ['seating'] },
    { words: ['extinguisher', 'burning', 'flame'], categories: ['fire safety'] },
    { words: ['podium', 'platform', 'dais', 'perform', 'mancha'], categories: ['stage'] },
    { words: ['climb', 'upstairs', 'seedhi'], categories: ['stairs'] },
    { words: ['booth', 'projection', 'lights'], categories: ['projector'] },
    { words: ['sound', 'audio', 'music'], categories: ['feature'] }
];

/** Walking distance in metres, or the straight line when the map has no route. */
function metresTo(from: Vec3Tuple, place: ArPlace, grid: WalkableGrid): number {
    return grid.route(from, place.position)?.metres ?? flatDistance(from, place.position) / grid.unitsPerMetre;
}

function byDistance(places: ArPlace[], from: Vec3Tuple, grid: WalkableGrid): ArPlace[] {
    return [...places].sort((a, b) => metresTo(from, a, grid) - metresTo(from, b, grid));
}

/** Places of a kind someone named by a word that is in no place's name or category. */
function placesBySynonym(words: string[], places: ArPlace[]): ArPlace[] {
    const wanted = new Set(SYNONYMS.filter((entry) => entry.words.some((word) => words.includes(word)))
        .flatMap((entry) => entry.categories));
    return wanted.size ? places.filter((place) => wanted.has(place.poi.category.toLocaleLowerCase())) : [];
}

/**
 * True when something the visitor said is in this place's name, kind or keywords. A word that only
 * turns up in a description is too weak: "exit" appears in the description of the stage steps, which
 * must not then count as a way out.
 */
function namesPlace(words: string[], place: ArPlace): boolean {
    const labels = splitWords([place.poi.name, place.poi.category, ...(place.poi.keywords ?? [])].join(' '));
    return words.some((word) => word.length >= 3 && labels.some((label) =>
        label === word || (Math.min(word.length, label.length) >= 4 && (label.startsWith(word) || word.startsWith(label)))));
}

/** The places a question is about, best first. */
function placesAsked(query: string, words: string[], places: ArPlace[]): ArPlace[] {
    const pois = places.map((place) => place.poi);
    const named = matchPlaces(query, pois);
    // A query of only filler words matches every place, which answers no question about one place
    const ranked = named.length === pois.length ? [] : named;
    const order = new Map(ranked.map((poi, index) => [poi.id, index]));
    const strong = places.filter((place) => order.has(place.poi.id) && namesPlace(words, place))
        .sort((a, b) => order.get(a.poi.id)! - order.get(b.poi.id)!);
    return strong.length ? strong : placesBySynonym(words, places);
}

/**
 * Picks which of the matching places the visitor meant: the one they named in full, otherwise the
 * closest, as someone asking for "an exit" or "a fire extinguisher" wants the one they reach soonest.
 */
function chooseAmong(matches: ArPlace[], words: string[], at: Surroundings): ArPlace | null {
    if (matches.length <= 1 || !at.position) return matches[0] ?? null;
    const fullyNamed = matches.find((place) => splitWords(place.poi.name).every((word) => words.includes(word)));
    return fullyNamed ?? byDistance(matches, at.position, at.grid)[0];
}

function here(place: ArPlace, at: Surroundings): { metres: number; side: string } | null {
    if (!at.position) return null;
    return { metres: metresTo(at.position, place, at.grid), side: describeSide(at.position, at.heading, place.position) };
}

/** Lists place names the way someone would say them: "the stage, the front row and the back exit". */
function listNames(places: ArPlace[]): string {
    const names = places.map((place) => place.poi.name.toLocaleLowerCase());
    if (names.length <= 1) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function describeNearby(at: Surroundings): Answer {
    if (!at.position) {
        return { text: `This space has ${at.places.length} places, including ${listNames(at.places.slice(0, 3))}.`, place: null, navigate: false };
    }
    const near = byDistance(at.places, at.position, at.grid).slice(0, 3);
    const parts = near.map((place) => {
        const spot = here(place, at)!;
        return `${place.poi.name.toLocaleLowerCase()} ${formatMetres(spot.metres)} ${spot.side}`;
    });
    return { text: `Near you: ${parts.join(', ')}.`, place: null, navigate: false };
}

function describeEverything(at: Surroundings): Answer {
    const kinds = new Map<string, number>();
    at.places.forEach((place) => kinds.set(place.poi.category, (kinds.get(place.poi.category) ?? 0) + 1));
    const summary = [...kinds].map(([kind, count]) => `${count} ${kind.toLocaleLowerCase()}`).join(', ');
    return { text: `This space has ${at.places.length} places: ${summary}. Say the one you want.`, place: null, navigate: false };
}

/**
 * Answers a spoken or typed question about this space from the map alone, with no network call.
 * Returns null when the question is not about getting around, so the caller can ask a model instead.
 */
export function answerLocally(query: string, at: Surroundings): Answer | null {
    const words = splitWords(query);
    if (!words.length) return null;

    const asksDistance = words.some((word) => DISTANCE.has(word));
    const asksDirection = words.some((word) => DIRECTION.has(word)) && !words.includes('take');
    const asksNearest = words.some((word) => NEAREST.has(word));
    const asksAround = words.some((word) => AROUND.has(word));
    const asksEverything = words.some((word) => EVERYTHING.has(word));

    const matches = placesAsked(query, words, at.places);
    const place = chooseAmong(asksNearest && at.position ? byDistance(matches, at.position, at.grid) : matches, words, at);

    if (!place) {
        if (asksAround || asksNearest) return describeNearby(at);
        if (asksEverything) return describeEverything(at);
        return null;
    }

    const name = place.poi.name;
    const spot = here(place, at);
    if (!spot) {
        return {
            text: `${name} is in this space. I will point the way as soon as the camera knows where you are.`,
            place,
            navigate: true
        };
    }
    if (asksDistance) {
        return { text: `${name} is about ${formatMetres(spot.metres)} away, ${spot.side}.`, place, navigate: true };
    }
    if (asksDirection) {
        return { text: `${name} is ${spot.side}, ${formatMetres(spot.metres)} away.`, place, navigate: true };
    }
    const lead = asksNearest ? `The nearest is ${name.toLocaleLowerCase()}` : name;
    return { text: `${lead}, ${formatMetres(spot.metres)} away ${spot.side}. Follow the arrows.`, place, navigate: true };
}
