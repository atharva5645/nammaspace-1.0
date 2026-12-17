import { useCallback, useEffect, useRef, useState } from 'react';

import { useVoiceInput } from '../search/useVoiceInput';

import { answerLocally } from './assistant';
import type { Answer, Surroundings } from './assistant';
import { askGemini, geminiReady } from './geminiAnswer';
import type { ArPlace } from './places';

type SearchBarProps = {
    /** Read fresh on every question, so an answer uses the position the visitor is at now. */
    surroundings: () => Surroundings;
    onGoTo: (place: ArPlace) => void;
    /** Spoken answers are shared with the turn-by-turn directions, so the toggle lives outside. */
    muted: boolean;
    onMutedChange: (muted: boolean) => void;
    speak: (text: string) => void;
    onBrowse: () => void;
};

const NOT_UNDERSTOOD = 'I did not catch a place in that. Try “take me to the stage” or “where is the nearest exit”.';

/**
 * The search bar over the camera view: ask for a place by voice or by typing.
 *
 * Questions about getting around are answered from the map on this device; anything else goes to a
 * model only when one is configured. An answer that names a place starts the walk to it straight away.
 */
export function SearchBar({ surroundings, onGoTo, muted, onMutedChange, speak, onBrowse }: SearchBarProps) {
    const [query, setQuery] = useState('');
    const [answer, setAnswer] = useState<Answer | null>(null);
    const [thinking, setThinking] = useState(false);
    const latest = useRef(0);
    const field = useRef<HTMLInputElement>(null);

    const respond = useCallback((result: Answer) => {
        setAnswer(result);
        if (result.place && result.navigate) {
            onGoTo(result.place);
            // The directions take the screen from here, so the question does not need to stay up
            setQuery(result.place.poi.name);
        }
        if (!muted) speak(result.text);
    }, [muted, onGoTo, speak]);

    const ask = useCallback(async (text: string) => {
        const question = text.trim();
        if (!question) return;
        const ticket = ++latest.current;
        setQuery(question);
        field.current?.blur();
        const local = answerLocally(question, surroundings());
        if (local) {
            respond(local);
            return;
        }
        if (!geminiReady) {
            respond({ text: NOT_UNDERSTOOD, place: null, navigate: false });
            return;
        }
        setThinking(true);
        const remote = await askGemini(question, surroundings());
        // A newer question has been asked in the meantime, so this answer is stale
        if (latest.current !== ticket) return;
        setThinking(false);
        respond(remote ?? { text: NOT_UNDERSTOOD, place: null, navigate: false });
    }, [respond, surroundings]);

    const voice = useVoiceInput({
        onInterim: setQuery,
        onResult: (transcripts) => { void ask(transcripts[0] ?? ''); }
    });

    // Starting to listen is the one thing worth a nudge, so the visitor knows it heard the tap
    useEffect(() => {
        if (voice.listening) navigator.vibrate?.(12);
    }, [voice.listening]);

    const toggle = () => {
        if (voice.listening) {
            voice.finish();
            return;
        }
        window.speechSynthesis?.cancel();
        setQuery('');
        setAnswer(null);
        voice.start();
    };

    const status = voice.error || (voice.listening ? 'Listening…' : thinking ? 'Thinking…' : '');
    // An answer that moved the map is already shown by the directions, so only keep the spoken-only ones
    const reply = answer && !answer.navigate ? answer.text : '';

    return (
        <section className="ns-ar-search" aria-label="Ask for a place">
            <form
                className={`ns-ar-search-bar ${voice.listening ? 'is-listening' : ''}`}
                onSubmit={(event) => { event.preventDefault(); void ask(query); }}
            >
                <button type="button" className="ns-ar-icon-button" onClick={onBrowse} aria-label="All places" title="All places">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
                </button>
                <input
                    ref={field}
                    type="search"
                    value={query}
                    placeholder={voice.listening ? 'Listening…' : 'Where to?'}
                    aria-label="Where to?"
                    autoComplete="off"
                    enterKeyHint="search"
                    onChange={(event) => { voice.stop(); setQuery(event.target.value); }}
                    // Typing here must not also walk the camera through the scene
                    onKeyDown={(event) => event.stopPropagation()}
                />
                {voice.supported && (
                    <button
                        type="button"
                        className={`ns-ar-mic ${voice.listening ? 'is-listening' : ''}`}
                        onClick={toggle}
                        aria-label={voice.listening ? 'Stop listening' : 'Ask by voice'}
                        title={voice.listening ? 'Stop listening' : 'Ask by voice. Your browser may send the audio to its speech service.'}
                    >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
                        </svg>
                    </button>
                )}
                <button
                    type="button"
                    className="ns-ar-icon-button"
                    aria-pressed={muted}
                    onClick={() => { onMutedChange(!muted); window.speechSynthesis?.cancel(); }}
                    aria-label={muted ? 'Turn the voice on' : 'Turn the voice off'}
                    title={muted ? 'Directions are shown only' : 'Directions are read aloud'}
                >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M5 9v6h4l5 4V5L9 9H5Z" />
                        {muted ? <path d="M17 9l4 6M21 9l-4 6" /> : <path d="M17.5 8.5a5 5 0 0 1 0 7" />}
                    </svg>
                </button>
            </form>
            {(status || reply) && (
                <p className={`ns-ar-search-note ${voice.listening ? 'is-listening' : ''}`} role="status">{status || reply}</p>
            )}
        </section>
    );
}
