import { useCallback, useEffect, useRef, useState } from 'react';

import { useVoiceInput } from '../search/useVoiceInput';

import { answerLocally } from './assistant';
import type { Answer, Surroundings } from './assistant';
import { askGemini, geminiReady } from './geminiAnswer';
import type { ArPlace } from './places';

type VoiceAssistantProps = {
    /** Read fresh on every question, so an answer uses the position the visitor is at now. */
    surroundings: () => Surroundings;
    onGoTo: (place: ArPlace) => void;
};

/** Reads an answer aloud, where the browser can. Cancels whatever it was saying first. */
function speak(text: string) {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-IN';
    utterance.rate = 1.05;
    synth.speak(utterance);
}

const NOT_UNDERSTOOD = 'I did not catch a place in that. Try “take me to the stage” or “where is the nearest exit”.';

/**
 * Ask about this space in your own words, by voice or by typing. Questions about getting around are
 * answered from the map on this computer; anything else goes to a model only when one is configured.
 */
export function VoiceAssistant({ surroundings, onGoTo }: VoiceAssistantProps) {
    const [query, setQuery] = useState('');
    const [answer, setAnswer] = useState<Answer | null>(null);
    const [thinking, setThinking] = useState(false);
    const [muted, setMuted] = useState(false);
    const latest = useRef(0);

    useEffect(() => () => window.speechSynthesis?.cancel(), []);

    const respond = useCallback((result: Answer) => {
        setAnswer(result);
        if (result.place && result.navigate) onGoTo(result.place);
        if (!muted) speak(result.text);
    }, [muted, onGoTo]);

    const ask = useCallback(async (text: string) => {
        const question = text.trim();
        if (!question) return;
        const ticket = ++latest.current;
        setQuery(question);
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

    return (
        <section className="ns-ar-ask" aria-label="Ask about this space">
            {(answer || query) && (
                <div className="ns-ar-ask-reply">
                    {query && <p className="ns-ar-ask-said">“{query}”</p>}
                    {answer && <p className="ns-ar-ask-answer" role="status">{answer.text}</p>}
                </div>
            )}
            <form
                className={`ns-ar-ask-bar ${voice.listening ? 'is-listening' : ''}`}
                onSubmit={(event) => { event.preventDefault(); void ask(query); }}
            >
                <input
                    type="text"
                    value={query}
                    placeholder={voice.listening ? 'Listening… say where you want to go' : 'Ask where something is'}
                    aria-label="Ask where something is"
                    autoComplete="off"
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
                    className="ns-ar-mute"
                    aria-pressed={muted}
                    onClick={() => { setMuted((on) => !on); window.speechSynthesis?.cancel(); }}
                    aria-label={muted ? 'Turn spoken answers on' : 'Turn spoken answers off'}
                    title={muted ? 'Answers are shown only' : 'Answers are read aloud'}
                >
                    {muted ? '🔇' : '🔊'}
                </button>
            </form>
            {status && <p className="ns-ar-ask-status" role="status">{status}</p>}
        </section>
    );
}
