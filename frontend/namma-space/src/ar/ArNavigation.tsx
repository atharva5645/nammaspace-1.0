import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import './ar-navigation.css';
import { availableScenes, scenesById } from '../config/sceneCatalog';
import { loadWalkableGrid } from '../navigation/walkableGrid';
import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneConfig, Vec3Tuple } from '../types/scene';

import type { Guidance } from './arMath';
import { ArSession } from './ArSession';
import type { ArStatus } from './ArSession';
import type { Surroundings } from './assistant';
import { Directions } from './Directions';
import { FloorMap } from './FloorMap';
import { PlaceList } from './PlaceList';
import { arPlaces, supportsAr } from './places';
import type { ArPlace } from './places';
import { SearchBar } from './SearchBar';
import { useSpokenDirections } from './spokenDirections';

/**
 * Camera-located AR walkthrough, opened with ?view=ar&scene=<id>.
 *
 * The live camera picture fills the screen and the route is drawn over it. There is nothing to set
 * up: the picture is matched against the map of the space by pipeline/locate/server.py, so the
 * visitor's position comes from what is in front of them. Ask where to go in your own words.
 */
export default function ArNavigation() {
    const requested = new URLSearchParams(window.location.search).get('scene');
    const scene = requested
        ? (Object.hasOwn(scenesById, requested) ? scenesById[requested] : undefined)
        : availableScenes.find(supportsAr);
    const [grid, setGrid] = useState<WalkableGrid | null>(null);
    const [error, setError] = useState('');
    const ready = scene && supportsAr(scene);
    const usable = window.isSecureContext && Boolean(navigator.mediaDevices);

    useEffect(() => {
        if (!ready) return;
        const abort = new AbortController();
        loadWalkableGrid(scene.walkableMap!, abort.signal).then(setGrid, () => {
            if (!abort.signal.aborted) setError('The map of this space could not be loaded. Check the connection and reload the page.');
        });
        return () => abort.abort();
    }, [ready, scene]);

    if (!ready || error || !usable) {
        return (
            <main className="ns-ar-notice" role="alert">
                <h1>AR navigation is not available here</h1>
                <p>
                    {error
                        || (!usable ? 'The camera only works on a secure page. Open this on localhost or over https.'
                            : 'This space needs a walkable map and at least two verified places first.')}
                </p>
                <a className="ns-ar-button" href={scene ? `?view=demo&scene=${encodeURIComponent(scene.id)}` : '?view=demo'}>Open the 3D viewer</a>
            </main>
        );
    }
    if (!grid) return <div className="ns-app-loading">Loading the map…</div>;
    return <ArGuide scene={scene} grid={grid} />;
}

function ArGuide({ scene, grid }: { scene: SceneConfig; grid: WalkableGrid }) {
    const places = useMemo(() => arPlaces(scene, grid), [scene, grid]);
    const [target, setTarget] = useState<ArPlace | null>(() => {
        const id = new URLSearchParams(window.location.search).get('to');
        return places.find(({ poi }) => poi.id === id) ?? null;
    });
    const [live, setLive] = useState(false);
    const [status, setStatus] = useState<ArStatus | null>(null);
    const [message, setMessage] = useState('');
    const [muted, setMuted] = useState(false);
    const [showPlaces, setShowPlaces] = useState(false);
    // The map shows where you are, so it is up from the start; the button folds it away
    const [showMap, setShowMap] = useState(true);
    // A canvas cannot be used again after its session ends, so every run gets a new one
    const [run, setRun] = useState(0);
    const session = useRef<ArSession | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    // The assistant reads this when a question is asked, so its answer uses the position of that moment
    const latest = useRef<ArStatus | null>(null);
    /** Set when a start was abandoned part-way, so it is tried again on the fresh canvas. */
    const retry = useRef(false);
    /**
     * The last place the camera was certainly at.
     *
     * Once somewhere is recognised it stays recognised: a fix that lapses for a moment leaves the map
     * where it was rather than throwing the visitor back to "finding where you are". The reading in
     * the corner turns amber meanwhile, so a held position is never passed off as a live one.
     */
    const [fix, setFix] = useState<{ position: Vec3Tuple; heading: number; route: Vec3Tuple[]; guidance: Guidance | null } | null>(null);

    // Held through a lapsed fix, so the directions do not blink out between them
    const guidance = status?.guidance ?? fix?.guidance ?? null;
    // Arrived: the way there is walked, so it leaves the map as well as the floor
    const arrived = guidance?.kind === 'arrived';
    const say = useSpokenDirections(target ? guidance : null, muted);

    useEffect(() => () => {
        session.current?.destroy();
        session.current = null;
    }, []);

    const stop = useCallback((reason = '') => {
        const ending = session.current;
        session.current = null;
        ending?.destroy();
        latest.current = null;
        setLive(false);
        setStatus(null);
        setFix(null);
        setShowPlaces(false);
        setMessage(reason);
        setRun((count) => count + 1);
    }, []);

    /**
     * Opens the camera. The picture fills the screen, so the 3D scene is never shown: `facing` is
     * always 'ahead', with the route drawn over what the camera sees.
     */
    const begin = useCallback(async () => {
        if (session.current) {
            // An attempt the browser never answered leaves a session behind. Drop it and come back
            // on a fresh canvas, or every later tap would be swallowed here and the page look dead.
            const stale = session.current;
            session.current = null;
            stale.destroy();
            retry.current = true;
            setRun((count) => count + 1);
            return;
        }
        setMessage('');
        let current: ArSession | null = null;
        try {
            current = new ArSession(canvas.current!, video.current!, grid, scene, 'ahead');
            session.current = current;
            current.onStatus = (next) => {
                latest.current = next;
                setStatus(next);
                if (next.position && !next.lost) {
                    setFix({ position: next.position, heading: next.heading, route: next.route, guidance: next.guidance });
                }
            };
            current.onEnd = stop;
            if (target) current.goTo(target.poi);
            await current.startLaptop();
            if (session.current !== current) return;
            setLive(true);
        } catch (reason) {
            if (session.current === current) stop(reason instanceof Error ? reason.message : 'The camera could not be started.');
        }
        // `target` is deliberately left out: it is only the place to start from, and changing it
        // afterwards goes through goTo() rather than opening the camera again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [grid, scene, stop]);

    /*
     * Straight to the camera, with no screen in between — but only where the camera is already
     * allowed. Asked for it unprompted, a browser may neither allow it nor refuse: it leaves the
     * request unanswered, with no prompt to answer, and the page would sit there looking dead. So
     * where the answer is not already yes, the tap-to-start screen below is shown instead, and the
     * camera is asked for inside that tap, where a browser always prompts.
     */
    useEffect(() => {
        let dropped = false;
        const allowed = navigator.permissions
            ?.query({ name: 'camera' as PermissionName })
            .then(({ state }) => state === 'granted', () => false) ?? Promise.resolve(false);
        void allowed.then((yes) => {
            if (yes && !dropped) void begin();
        });
        return () => { dropped = true; };
    }, [begin]);

    // A start that had to drop a half-open session comes back here, once its new canvas is in place
    useEffect(() => {
        if (!retry.current) return;
        retry.current = false;
        const again = window.setTimeout(() => void begin());
        return () => window.clearTimeout(again);
    }, [run, begin]);

    const goTo = useCallback((place: ArPlace) => {
        setTarget(place);
        session.current?.goTo(place.poi);
        setShowPlaces(false);
    }, []);

    const clearTarget = useCallback(() => {
        setTarget(null);
        session.current?.goTo(null);
    }, []);

    const surroundings = useCallback((): Surroundings => ({
        places,
        grid,
        position: latest.current?.position ?? null,
        heading: latest.current?.heading ?? 0
    }), [places, grid]);

    const shown = status?.position && !status.lost
        ? { position: status.position, heading: status.heading, route: status.route }
        : fix;
    // Only before the very first fix: after that the map holds its place instead of starting over
    const searching = live && !fix;

    return (
        <main className="ns-ar">
            <video ref={video} className="ns-ar-video" playsInline muted aria-hidden="true" />
            <canvas key={run} ref={canvas} className="ns-ar-canvas" aria-hidden="true" />

            {live && (
                <div className="ns-ar-overlay">
                    <SearchBar
                        surroundings={surroundings}
                        onGoTo={goTo}
                        muted={muted}
                        onMutedChange={setMuted}
                        speak={say}
                        onBrowse={() => setShowPlaces(true)}
                    />

                    {searching && (
                        <div className="ns-ar-finding" role="status">
                            <span className="ns-ar-scan" aria-hidden="true" />
                            <p>Finding where you are</p>
                            <small>Point the camera at the room — walls, seats or doors, not the floor.</small>
                        </div>
                    )}

                    {fix && status?.noRoute && target && (
                        <div className="ns-ar-finding" role="status">
                            <p>No route to {target.poi.name}</p>
                            <small>The map has no walkable way there.</small>
                            <button type="button" className="ns-ar-button is-quiet" onClick={clearTarget}>Pick somewhere else</button>
                        </div>
                    )}

                    {fix && !target && !showPlaces && (
                        <div className="ns-ar-prompt" role="status">
                            <p>Where do you want to go?</p>
                            <small>Tap the microphone and say a place, or type it.</small>
                        </div>
                    )}

                    {/* The map and the controls share one row along the bottom, so neither can cover the other */}
                    <div className="ns-ar-aside">
                        {showMap ? (
                            <FloorMap className="ns-ar-map" grid={grid} bounds={scene.bounds} position={shown?.position ?? null}
                                heading={shown?.heading ?? 0} route={arrived ? [] : shown?.route ?? []} target={target?.position ?? null} />
                        ) : <span />}
                        <div className="ns-ar-tools">
                            {fix && (
                                <span className={`ns-ar-signal ${status?.coasting ? 'is-coasting' : ''}`} title="Position fixes a second">
                                    {status?.coasting ? 'holding' : `${Math.round(status?.fixRate ?? 0)}/s`}
                                </span>
                            )}
                            <button type="button" className={`ns-ar-icon-button is-round ${showMap ? 'is-on' : ''}`}
                                aria-pressed={showMap} onClick={() => setShowMap((on) => !on)} aria-label="Floor map" title="Floor map">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3 3 5.5v16L9 19l6 2.5 6-2.5v-16L15 5.5 9 3Zm0 0v16m6-13.5v16" /></svg>
                            </button>
                        </div>
                    </div>

                    {guidance && target && !status?.noRoute && (
                        <Directions guidance={guidance} target={target} coasting={Boolean(status?.coasting)} onStop={clearTarget} />
                    )}

                    {showPlaces && (
                        <section className="ns-ar-sheet">
                            <PlaceList label="Where do you want to go?" places={places} selectedId={target?.poi.id ?? null} onSelect={goTo} />
                            <button type="button" className="ns-ar-button is-quiet" onClick={() => setShowPlaces(false)}>Close</button>
                        </section>
                    )}
                </div>
            )}

            {!live && (
                <div className="ns-ar-start">
                    <h1>Find your way in {scene.name}</h1>
                    <p>Point the camera at the room and ask where you want to go.</p>
                    {message && <p className="ns-ar-error" role="alert">{message}</p>}
                    <button type="button" className="ns-ar-button" onClick={() => void begin()}>Start the camera</button>
                </div>
            )}
        </main>
    );
}
