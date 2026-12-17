import { useEffect, useMemo, useRef, useState } from 'react';

import { matchPlaces, pickSpokenPlace } from '../search/matchPlaces';
import { useVoiceInput } from '../search/useVoiceInput';
import { VoiceButton } from '../search/VoiceButton';
import type { SceneConfig, VenuePoi } from '../types/scene';

type PoiSearchProps = {
    scene: SceneConfig;
    selectedPoi: VenuePoi | null;
    outlineColor: string | null;
    draftMapReady: boolean;
    routeSummary?: { distance: number; instruction: string } | null;
    onOutlineColorChange: (color: string) => void;
    onSelect: (poi: VenuePoi) => void;
    onFlyTo?: (poi: VenuePoi) => void;
    onClear: () => void;
};

export function PoiSearch({ scene, selectedPoi, outlineColor, draftMapReady, routeSummary, onOutlineColorChange, onSelect, onFlyTo, onClear }: PoiSearchProps) {
    const [query, setQuery] = useState('');
    const [isOpen, setIsOpen] = useState(true);
    const inputRef = useRef<HTMLInputElement>(null);
    const pois = scene.pois ?? [];
    const matches = useMemo(() => matchPlaces(query, pois), [query, pois]);
    const voice = useVoiceInput({
        onInterim: setQuery,
        onResult: (transcripts) => {
            const { transcript, poi } = pickSpokenPlace(transcripts, pois);
            setQuery(transcript);
            if (poi) onSelect(poi);
        }
    });
    const placedCount = pois.filter((poi) => poi.coordinateStatus === 'verified' && poi.viewerPosition && poi.viewpoint).length;
    const draftCount = pois.filter((poi) => poi.coordinateStatus === 'draft').length;

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const tag = (event.target as HTMLElement)?.tagName;
            if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
            if (event.key === '/') {
                event.preventDefault();
                if (document.pointerLockElement) document.exitPointerLock();
                setIsOpen(true);
                window.setTimeout(() => inputRef.current?.focus(), 0);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    return (
        <aside className={`ns-poi-panel ${isOpen ? '' : 'is-collapsed'}`} aria-label="Venue points of interest" onPointerDown={(event) => event.stopPropagation()}>
            {!isOpen && <div className="ns-poi-toolbar">
                <button type="button" className="ns-poi-toolbar-title" onClick={() => setIsOpen(true)}
                    aria-expanded="false" aria-label={`Open ${scene.name} points of interest`}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
                    <span>POIs</span>
                    <strong>{pois.length}</strong>
                </button>
            </div>}
            {isOpen && <>
            <header className="ns-poi-panel-header">
                <div>
                    <span className="ns-panel-eyebrow">Points of interest</span>
                    <h2>{scene.name}</h2>
                </div>
                <button type="button" className="ns-poi-panel-close" onClick={() => setIsOpen(false)} aria-label="Close points of interest">×</button>
            </header>
            <label className="ns-poi-search-label" htmlFor="poi-search">Search this venue</label>
            <div className="ns-poi-search-row">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
                <input
                    ref={inputRef}
                    id="poi-search"
                    value={query}
                    onChange={(event) => { voice.stop(); setQuery(event.target.value); }}
                    placeholder={voice.listening ? 'Listening… say a place' : 'Search POIs or categories (/)'}
                    autoComplete="off"
                />
                {voice.supported && <VoiceButton listening={voice.listening} onClick={voice.listening ? voice.finish : voice.start} />}
            </div>
            {voice.error && <p className="ns-poi-search-label" role="status">{voice.error}</p>}

            <div className="ns-poi-results" role="listbox" aria-label={`${scene.name} POIs`}>
                {matches.map((poi) => (
                    <button
                        key={poi.id}
                        type="button"
                        role="option"
                        aria-selected={selectedPoi?.id === poi.id}
                        className={`ns-poi-result ${selectedPoi?.id === poi.id ? 'active' : ''}`}
                        onClick={() => onSelect(poi)}
                    >
                        <span className="ns-poi-result-name">{poi.name}</span>
                        <span className="ns-poi-result-category">{poi.category}</span>
                        {poi.coordinateStatus !== 'verified' && <span className="ns-poi-placeholder">{poi.coordinateStatus === 'draft' ? 'Draft' : 'Unplaced'}</span>}
                    </button>
                ))}
                {!matches.length && <div className="ns-poi-empty">
                    <span aria-hidden="true">⌕</span>
                    <strong>No matching POIs</strong>
                    <p>Try another name or category.</p>
                </div>}
            </div>

            {selectedPoi && (
                <div className="ns-poi-selection" aria-live="polite">
                    <div>
                        <strong>{selectedPoi.name}</strong>
                        <span>{selectedPoi.category}</span>
                    </div>
                    <button type="button" onClick={onClear} aria-label="Clear selected POI">×</button>
                    {selectedPoi.photo && (
                        <img className="ns-poi-photo" src={selectedPoi.photo} alt={selectedPoi.name} />
                    )}
                    {selectedPoi.description && <p>{selectedPoi.description}</p>}
                    {routeSummary && (
                        <p className="ns-poi-route-info">
                            <strong>{routeSummary.instruction}</strong> · {routeSummary.distance < 10 ? routeSummary.distance.toFixed(1) : Math.round(routeSummary.distance)} m walk
                        </p>
                    )}
                    {selectedPoi.viewpoint && selectedPoi.coordinateStatus === 'verified' && onFlyTo && (
                        <button type="button" className="ns-poi-fly-btn" onClick={() => onFlyTo(selectedPoi)}>
                            Fly to view ↗
                        </button>
                    )}
                    {selectedPoi.coordinateStatus === 'draft' && selectedPoi.viewerPosition && (
                        <p>Draft world position: <code>{selectedPoi.viewerPosition.map((value) => value.toFixed(4)).join(', ')}</code>{selectedPoi.draftOutline ? 'The colored dashed outline is saved with this POI as a draft shape. ' : draftMapReady ? 'The colored dashed outline is the current unsaved calibration boundary. Save it to this POI in coordinate calibration. ' : 'No outline is saved yet. Pick three or four corners in coordinate calibration. '}Saved in this browser for {scene.name}. Check its position before publishing it or using it for a route.</p>
                    )}
                    {outlineColor && <label className="ns-poi-outline-color">Outline color
                        <input type="color" value={outlineColor} onChange={(event) => onOutlineColorChange(event.target.value)}
                            aria-label={`Outline color for ${selectedPoi.name}`} />
                    </label>}
                    {selectedPoi.coordinateStatus === 'placeholder' && (
                        <p>Coordinates are intentionally blank. Add measured viewer, floor-map, and nearby-view values in <code>src/config/poiCatalog.ts</code>.</p>
                    )}
                </div>
            )}

            <p className="ns-poi-setup-note">
                <span className={`ns-status-dot ${placedCount ? 'is-ready' : ''}`} aria-hidden="true" />
                <span>{placedCount ? `${placedCount} verified POI${placedCount === 1 ? '' : 's'}` : 'No verified POIs'}{draftCount ? ` · ${draftCount} draft${draftCount === 1 ? '' : 's'}` : ''}</span>
            </p>
            </>}
        </aside>
    );
}
