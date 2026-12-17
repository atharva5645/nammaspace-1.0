import { formatMetres } from './arMath';
import type { Answer, Surroundings } from './assistant';
import type { ArPlace } from './places';

/**
 * An optional fallback for questions the map cannot answer on its own, such as an unusual wording
 * or a request with several conditions. Everything about getting around is answered on this computer
 * by `answerLocally`; this runs only when that returns nothing and a key is configured.
 *
 * Set VITE_GEMINI_API_KEY in frontend/namma-space/.env.local to switch it on. The question and the
 * list of place names are then sent to Google. Nothing is sent without a key, and no camera picture
 * is ever sent: pictures stay on this computer with the position finder.
 */
const KEY = import.meta.env.VITE_GEMINI_API_KEY as string | undefined;
const MODEL = (import.meta.env.VITE_GEMINI_MODEL as string | undefined) || 'gemini-2.0-flash';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIMEOUT_MS = 6000;

/** True when a key is configured, so the interface can say that harder questions are understood. */
export const geminiReady = Boolean(KEY);

type Reply = { answer?: unknown; placeId?: unknown; navigate?: unknown };

/** Strips the ```json fence some replies are wrapped in. */
function parseReply(text: string): Reply | null {
    const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
    try {
        const value: unknown = JSON.parse(body);
        return value && typeof value === 'object' ? value as Reply : null;
    } catch {
        return null;
    }
}

function describePlaces(at: Surroundings): string {
    return at.places.map((place) => {
        const distance = at.position ? `, ${formatMetres(Math.hypot(
            place.position[0] - at.position[0], place.position[2] - at.position[2]) / at.grid.unitsPerMetre)} away` : '';
        return `- id=${place.poi.id} | ${place.poi.name} | ${place.poi.category}${distance}`;
    }).join('\n');
}

export async function askGemini(query: string, at: Surroundings): Promise<Answer | null> {
    if (!KEY) return null;
    const prompt = [
        'You help a visitor find their way inside one room. Answer only from the list of places below.',
        'Reply with JSON only: {"answer": string, "placeId": string|null, "navigate": boolean}.',
        'Keep "answer" to one short sentence that will be read aloud. Use "placeId" only from the list.',
        'Set "navigate" to true when the visitor should be guided there.',
        'If the question is not about this room, say so in "answer" and use null and false.',
        '',
        'Places:',
        describePlaces(at),
        '',
        at.position ? 'The visitor is inside the room and their position is known.' : 'The visitor has not been located yet.',
        '',
        `Question: ${query}`
    ].join('\n');

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(`${ENDPOINT}/${MODEL}:generateContent?key=${encodeURIComponent(KEY)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: abort.signal,
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.2, maxOutputTokens: 200, responseMimeType: 'application/json' }
            })
        });
        if (!response.ok) return null;
        const data = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        const reply = typeof text === 'string' ? parseReply(text) : null;
        if (!reply || typeof reply.answer !== 'string' || !reply.answer.trim()) return null;
        const place: ArPlace | null = at.places.find(({ poi }) => poi.id === reply.placeId) ?? null;
        return { text: reply.answer.trim(), place, navigate: Boolean(reply.navigate) && Boolean(place) };
    } catch {
        // A refused or slow call falls back to the plain "not understood" reply
        return null;
    } finally {
        clearTimeout(timer);
    }
}
