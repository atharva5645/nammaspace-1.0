import type { VenuePoi } from '../types/scene';

/** Words people say around the place they want, in English and romanised Hindi. */
const FILLER = new Set(('a an the is are am i we me my to of for at in on it this that there here where what which how way can could would ' +
    'you please want need like go going get take show find search look locate navigate bring lead walk reach see tell nearest closest ' +
    'hey ok okay hi hello and do does be s m re lets let us ' +
    'kahan kaha kidhar hai hain ka ki ke ko mujhe mujhko humein le chalo chal jana jaana dikhao dikha batao bata do karo mein tak paas yahan').split(' '));

const splitWords = (text: string) => text.toLocaleLowerCase().normalize('NFKC').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** The words that name a place. A phrase made only of filler, such as "way in", is kept whole. */
function searchWords(query: string): string[] {
    const words = splitWords(query);
    const useful = words.filter((word) => !FILLER.has(word));
    return [...new Set(useful.length ? useful : words)];
}

/** True when the words differ by one letter added, dropped or changed, as with a misheard word. */
function nearlySame(a: string, b: string): boolean {
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    let start = 0;
    while (start < a.length && a[start] === b[start]) start++;
    let endA = a.length, endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    return endA - start <= 1 && endB - start <= 1;
}

function wordScore(word: string, name: string[], tags: string[], description: string[]): number {
    if (name.includes(word)) return 5;
    if (tags.includes(word)) return 4;
    if (name.some((other) => other.startsWith(word))) return 3.5;
    if (tags.some((other) => other.startsWith(word))) return 3;
    if ([...name, ...tags].some((other) => nearlySame(word, other))) return 2.5;
    return description.some((other) => other.startsWith(word)) ? 1 : 0;
}

type PlaceMatch = { poi: VenuePoi; matched: number; score: number; fullName: boolean };

function rankPlaces(query: string, pois: VenuePoi[]): PlaceMatch[] {
    const words = searchWords(query);
    const ranked = pois.map((poi) => {
        const name = splitWords(poi.name);
        const tags = splitWords([poi.category, ...(poi.keywords ?? [])].join(' '));
        const description = splitWords(poi.description ?? '');
        const scores = words.map((word) => wordScore(word, name, tags, description));
        const covered = name.filter((word) => words.includes(word)).length / Math.max(1, name.length);
        return {
            poi,
            matched: scores.filter((score) => score > 0).length,
            score: scores.reduce((sum, score) => sum + score, 0) + covered * 3,
            fullName: covered === 1
        };
    });
    // Keep the places that fit the most words, so one unknown word does not empty the list
    const most = Math.max(0, ...ranked.map((match) => match.matched));
    return most ? ranked.filter((match) => match.matched === most).sort((a, b) => b.score - a.score) : [];
}

/** Places that fit what was typed, best first; all of them for an empty query. */
export function matchPlaces(query: string, pois: VenuePoi[]): VenuePoi[] {
    return splitWords(query).length ? rankPlaces(query, pois).map((match) => match.poi) : pois;
}

/**
 * Picks the place someone asked for by voice. `transcripts` are the recogniser's guesses, best first;
 * the first one understood in full counts, else the first one understood in part. `poi` is the best fit, or null when nothing fits;
 * `certain` is false when other places fit about equally well, so the visitor should be able to switch.
 */
export function pickSpokenPlace(transcripts: string[], pois: VenuePoi[]): { transcript: string; poi: VenuePoi | null; certain: boolean } {
    // A word found only in a description is too weak to act on
    const guesses = transcripts.map((transcript) => ({ transcript, ranked: rankPlaces(transcript, pois) }))
        .filter(({ ranked }) => ranked.length && ranked[0].score >= 2);
    const guess = guesses.find(({ transcript, ranked }) => ranked[0].matched === searchWords(transcript).length) ?? guesses[0];
    if (guess) {
        const { transcript, ranked: [best, next] } = guess;
        const certain = !next || (best.score > next.score && (best.fullName || next.score < best.score * 0.6));
        return { transcript, poi: best.poi, certain };
    }
    return { transcript: transcripts[0] ?? '', poi: null, certain: false };
}
