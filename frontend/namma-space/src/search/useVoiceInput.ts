import { useCallback, useEffect, useRef, useState } from 'react';

/** The parts of the Web Speech API used here; TypeScript does not ship the recogniser itself. */
type Recognizer = {
    lang: string;
    interimResults: boolean;
    maxAlternatives: number;
    onresult: ((event: { results: SpeechRecognitionResultList }) => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start: () => void;
    abort: () => void;
};

type SpeechWindow = Window & { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };

const ERRORS: Record<string, string> = {
    'not-allowed': 'Microphone access is blocked. Allow it in the browser’s site settings.',
    'service-not-allowed': 'Voice search is turned off in this browser.',
    'audio-capture': 'No microphone found.',
    'no-speech': 'Didn’t hear anything. Try again.',
    'network': 'Voice search needs an internet connection.'
};

type VoiceInputOptions = {
    /** Words heard so far, while the person is still speaking. */
    onInterim: (text: string) => void;
    /** Everything the person may have said, most likely first. */
    onResult: (transcripts: string[]) => void;
};

/** One spoken phrase at a time through the browser's speech recognition. `supported` is false where it is missing, as in Firefox. */
export function useVoiceInput(options: VoiceInputOptions) {
    const [listening, setListening] = useState(false);
    const [error, setError] = useState('');
    const active = useRef<Recognizer | null>(null);
    const heard = useRef<string[]>([]);
    const handlers = useRef(options);
    useEffect(() => { handlers.current = options; });

    const { SpeechRecognition, webkitSpeechRecognition } = window as SpeechWindow;
    const Recognition = SpeechRecognition ?? webkitSpeechRecognition;

    /** Stops listening and drops what was heard. */
    const stop = useCallback(() => {
        const recognizer = active.current;
        active.current = null;
        setListening(false);
        recognizer?.abort();
    }, []);
    useEffect(() => stop, [stop]);

    /** Stops listening and uses what was heard so far. */
    const finish = useCallback(() => {
        if (!active.current) return;
        stop();
        if (heard.current.length) handlers.current.onResult(heard.current);
    }, [stop]);

    const start = useCallback(() => {
        if (!Recognition || active.current) return;
        const recognizer = new Recognition();
        // Indian English writes Hindi words in Latin letters, like the keywords of the places
        recognizer.lang = 'en-IN';
        recognizer.interimResults = true;
        recognizer.maxAlternatives = 5;
        // After stop(), late events of the old recogniser are ignored
        recognizer.onresult = ({ results }) => {
            if (active.current !== recognizer) return;
            const latest = results[results.length - 1];
            const transcripts = Array.from(latest, (guess) => guess.transcript.trim()).filter(Boolean);
            if (!transcripts.length) return;
            heard.current = transcripts;
            if (latest.isFinal) finish();
            else handlers.current.onInterim(transcripts[0]);
        };
        recognizer.onerror = ({ error: code }) => {
            if (active.current !== recognizer) return;
            if (code !== 'aborted') setError(ERRORS[code] ?? 'Voice search did not work. Try again.');
            stop();
        };
        // Some browsers end without ever marking a result as final
        recognizer.onend = () => { if (active.current === recognizer) finish(); };
        active.current = recognizer;
        heard.current = [];
        setError('');
        setListening(true);
        try {
            recognizer.start();
        } catch {
            setError('Voice search did not work. Try again.');
            stop();
        }
    }, [Recognition, stop, finish]);

    return { supported: Boolean(Recognition), listening, error, start, stop, finish };
}
