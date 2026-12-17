import { useId, useRef, useState } from 'react';

import type { VenuePoi } from '../types/scene';

import { matchPlaces, pickSpokenPlace } from './matchPlaces';
import { useVoiceInput } from './useVoiceInput';
import { VoiceButton } from './VoiceButton';
import './place-search.css';

type PlaceSearchProps = {
    /** Places with a measured position. */
    pois: VenuePoi[];
    selectedPoi: VenuePoi | null;
    onSelect: (poi: VenuePoi) => void;
    onClear: () => void;
};

/** Visitor search: type a place and choose it, or say it, to see the way there. */
export function PlaceSearch({ pois, selectedPoi, onSelect, onClear }: PlaceSearchProps) {
    const id = useId();
    const root = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const [query, setQuery] = useState('');
    const [isOpen, setIsOpen] = useState(false);
    const matches = matchPlaces(query, pois);

    const choose = (poi: VenuePoi) => {
        setQuery(poi.name);
        setIsOpen(false);
        onSelect(poi);
    };
    const voice = useVoiceInput({
        onInterim: setQuery,
        onResult: (transcripts) => {
            const { transcript, poi, certain } = pickSpokenPlace(transcripts, pois);
            if (poi && certain) {
                choose(poi);
                return;
            }
            // Show the best fit straight away and leave the list open to switch to another
            setQuery(transcript);
            setIsOpen(true);
            if (poi) onSelect(poi);
        }
    });
    const toggleVoice = () => {
        if (voice.listening) {
            voice.finish();
            return;
        }
        setQuery('');
        setIsOpen(false);
        voice.start();
    };
    const clear = () => {
        voice.stop();
        setQuery('');
        setIsOpen(false);
        onClear();
        input.current?.focus();
    };

    return (
        // The handlers only watch keys and focus passing through from the controls inside
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div ref={root} className="ns-place-search" role="search" aria-label="Find a place"
            onBlur={(event) => { if (!root.current?.contains(event.relatedTarget)) setIsOpen(false); }}
            onKeyDown={(event) => {
                // Keys used here must not also move the camera
                event.stopPropagation();
                if (event.key === 'Escape') {
                    voice.stop();
                    setIsOpen(false);
                }
            }}>
            <div className={`ns-place-search-bar ${voice.listening ? 'is-listening' : ''}`}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
                <input
                    ref={input}
                    type="text"
                    value={query}
                    placeholder={voice.listening ? 'Listening… say a place' : 'Search places'}
                    aria-label="Search places"
                    aria-controls={`${id}-results`}
                    aria-expanded={isOpen}
                    role="combobox"
                    aria-autocomplete="list"
                    autoComplete="off"
                    onFocus={() => { if (!selectedPoi) setIsOpen(true); }}
                    onClick={() => setIsOpen(true)}
                    onChange={(event) => {
                        voice.stop();
                        setQuery(event.target.value);
                        setIsOpen(true);
                    }}
                    onKeyDown={(event) => { if (event.key === 'Enter' && query.trim() && matches.length) choose(matches[0]); }}
                />
                {(query || selectedPoi) && !voice.listening && (
                    <button type="button" className="ns-place-search-clear" onClick={clear} aria-label="Clear search">×</button>
                )}
                {voice.supported && <VoiceButton listening={voice.listening} onClick={toggleVoice} />}
            </div>
            <p className="ns-place-search-status" role="status">
                {voice.error || (voice.listening ? 'Try “take me to the stage”' : '')}
            </p>
            <ul id={`${id}-results`} aria-label="Places" hidden={!isOpen}>
                {matches.map((poi) => (
                    <li key={poi.id}>
                        <button type="button" aria-pressed={poi.id === selectedPoi?.id} onClick={() => choose(poi)}>
                            <span>{poi.name}</span>
                            <small>{poi.category}</small>
                        </button>
                    </li>
                ))}
                {!matches.length && <li className="ns-place-search-empty">No place matches “{query.trim()}”.</li>}
            </ul>
        </div>
    );
}
