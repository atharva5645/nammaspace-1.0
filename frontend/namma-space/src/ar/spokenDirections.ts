import { useCallback, useEffect, useRef } from 'react';

import { formatMetres } from './arMath';
import type { Guidance } from './arMath';

/** Close enough that the turn is the next thing to do, rather than something coming up. */
const NOW_M = 4;

/** Reads a line aloud, dropping whatever it was saying. Arriving is said slower and at full volume. */
export function speak(text: string, announce = false) {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-IN';
    utterance.rate = announce ? 0.95 : 1.05;
    utterance.volume = 1;
    utterance.pitch = 1;
    synth.speak(utterance);
}

/**
 * What the directions amount to right now, ignoring the metres ticking down.
 *
 * The distance changes every frame, so it cannot decide when to speak: a turn is announced once when
 * it comes into view and once more when it is the next thing to do, and a straight stretch is
 * announced once when it begins.
 */
function moment(guidance: Guidance): string {
    if (guidance.kind === 'left' || guidance.kind === 'right') {
        return `${guidance.kind}-${guidance.metres <= NOW_M ? 'now' : 'ahead'}`;
    }
    return guidance.kind;
}

/** "Turn left" close up, "In 12 m, turn left" further off: how a road navigator would say it. */
function phrase(guidance: Guidance): string {
    if (guidance.kind === 'arrived') return 'You have reached your destination';
    if (guidance.kind === 'turn-around') return 'Turn around';
    if (guidance.kind === 'straight') return guidance.text;
    return guidance.metres <= NOW_M ? guidance.text : `In ${formatMetres(guidance.metres)}, ${guidance.text.toLowerCase()}`;
}

/**
 * Speaks the directions as they change, the way a road navigator does, and returns a way to say a
 * one-off line such as an answer to a question. Both fall silent while the voice is off.
 */
export function useSpokenDirections(guidance: Guidance | null, muted: boolean) {
    const said = useRef('');

    useEffect(() => {
        if (muted) window.speechSynthesis?.cancel();
    }, [muted]);

    useEffect(() => () => window.speechSynthesis?.cancel(), []);

    useEffect(() => {
        if (!guidance) {
            said.current = '';
            return;
        }
        const next = moment(guidance);
        if (next === said.current) return;
        said.current = next;
        if (muted) return;
        const arrived = guidance.kind === 'arrived';
        speak(phrase(guidance), arrived);
        if (arrived) navigator.vibrate?.([120, 80, 120, 80, 200]);
    }, [guidance, muted]);

    return useCallback((text: string) => {
        if (!muted) speak(text);
    }, [muted]);
}
