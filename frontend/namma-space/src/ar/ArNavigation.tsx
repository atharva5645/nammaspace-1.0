import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import './ar-navigation.css';
import { availableScenes, scenesById } from '../config/sceneCatalog';
import { loadWalkableGrid } from '../navigation/walkableGrid';
import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneConfig } from '../types/scene';

import { describeSide, formatMetres } from './arMath';
import { ArSession } from './ArSession';
import type { ArStatus, CameraFacing } from './ArSession';
import type { Surroundings } from './assistant';
import { CameraLocating } from './cameraLocating';
import { FloorMap } from './FloorMap';
import { geminiReady } from './geminiAnswer';
import { PlaceList } from './PlaceList';
import { arPlaces, supportsAr } from './places';
import type { ArPlace } from './places';
import { VoiceAssistant } from './VoiceAssistant';

type Stage = 'setup' | 'starting' | 'guide';

/**
 * Camera-located AR walkthrough, opened with ?view=ar&scene=<id>.
 *
 * There is nothing to set up: the camera picture is matched against the map of the space by
 * pipeline/locate/server.py on this computer, so the visitor's position is found from what is in
 * front of them. Ask where you want to go in your own words, by voice or by typing.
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
    const [stage, setStage] = useState<Stage>('setup');
    const [status, setStatus] = useState<ArStatus | null>(null);
    const [message, setMessage] = useState('');
    /**
     * A laptop's built-in camera looks back at the person, so the 3D scene is drawn ahead of them.
     * A phone is carried with its back camera pointing the way they walk, so its live picture is
     * shown with the arrows on it. ?facing=me or ?facing=ahead overrides the choice either way.
     */
    const facing: CameraFacing = useMemo(() => {
        const asked = new URLSearchParams(window.location.search).get('facing');
        if (asked === 'ahead' || asked === 'me') return asked;
        return window.matchMedia('(pointer: coarse)').matches ? 'ahead' : 'me';
    }, []);
    const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
    const [showPlaces, setShowPlaces] = useState(false);
    // A canvas cannot be used again after its session ends, so every run gets a new one
    const [run, setRun] = useState(0);
    const session = useRef<ArSession | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    // The assistant reads this when a question is asked, so its answer uses the position of that moment
    const latest = useRef<ArStatus | null>(null);

    useEffect(() => () => {
        session.current?.destroy();
        session.current = null;
    }, []);

    const stop = (reason = '') => {
        const ending = session.current;
        session.current = null;
        ending?.destroy();
        latest.current = null;
        setStage('setup');
        setStatus(null);
        setShowPlaces(false);
        setMessage(reason);
        setRun((count) => count + 1);
    };

    // Nothing may be awaited before the camera call: browsers only grant access inside the click
    const begin = async () => {
        setMessage('');
        setStage('starting');
        let current: ArSession | null = null;
        try {
            current = new ArSession(canvas.current!, video.current!, grid, scene, facing);
            session.current = current;
            current.onStatus = (next) => {
                latest.current = next;
                setStatus(next);
            };
            current.onEnd = stop;
            if (target) current.goTo(target.poi);
            await current.startLaptop();
            if (session.current !== current) return;
            setStage('guide');
            setCameras(await CameraLocating.cameras());
        } catch (reason) {
            if (session.current === current) stop(reason instanceof Error ? reason.message : 'The camera could not be started.');
        }
    };

    const goTo = useCallback((place: ArPlace) => {
        setTarget(place);
        session.current?.goTo(place.poi);
        setShowPlaces(false);
    }, []);

    const surroundings = useCallback((): Surroundings => ({
        places,
        grid,
        position: latest.current?.position ?? null,
        heading: latest.current?.heading ?? 0
    }), [places, grid]);

    const guidance = status?.guidance;
    const arrived = guidance?.kind === 'arrived';
    const located = Boolean(status?.position) && !status?.lost;

    let title = 'Finding where you are…';
    let detail = 'Point the camera at the room. It needs to see walls, seats or doors, not only you.';
    if (located && !target) {
        title = 'Where do you want to go?';
        detail = `Found you in ${scene.name}. Ask for a place, or pick one from the list.`;
    } else if (located && status?.noRoute) {
        title = 'No route found';
        detail = `The map has no walkable way to ${target?.poi.name}.`;
    } else if (guidance && target) {
        title = guidance.text;
        detail = arrived && status?.position
            ? `${target.poi.name}: ${describeSide(status.position, status.heading, target.position)}`
            : `${target.poi.name} · ${formatMetres(guidance.metres)} left`;
    } else if (located && target) {
        title = 'Finding the route…';
        detail = target.poi.name;
    }

    return (
        <main className="ns-ar">
            <video ref={video} className={`ns-ar-video ${facing === 'me' ? 'is-inset' : ''}`} playsInline muted aria-hidden="true" />
            <canvas key={run} ref={canvas} className="ns-ar-canvas" aria-hidden="true" />

            {stage === 'guide' && (
                <div className="ns-ar-overlay">
                    <section className="ns-ar-card ns-ar-top" aria-label="Directions">
                        {guidance && !arrived && target && (
                            <svg className="ns-ar-direction" viewBox="0 0 48 48" aria-hidden="true" style={{ rotate: `${guidance.bearing}deg` }}>
                                <path d="M24 5 39 41 24 33 9 41Z" />
                            </svg>
                        )}
                        <div>
                            <h2 role="status">{title}</h2>
                            {detail && <p>{detail}</p>}
                        </div>
                    </section>

                    {showPlaces ? (
                        <section className="ns-ar-card ns-ar-sheet">
                            <PlaceList label="Where do you want to go?" places={places} selectedId={target?.poi.id ?? null} onSelect={goTo} />
                            <button type="button" className="ns-ar-button is-quiet" onClick={() => setShowPlaces(false)}>Back</button>
                        </section>
                    ) : (
                        <div className="ns-ar-bottom ns-ar-guide">
                            <FloorMap className="ns-ar-map" grid={grid} bounds={scene.bounds} position={status?.position ?? null}
                                heading={status?.heading ?? 0} route={status?.route ?? []} target={target?.position ?? null} />
                            {located && (
                                <p className={`ns-ar-tracking ${status?.coasting ? 'is-coasting' : ''}`}>
                                    {status?.coasting
                                        ? 'Holding your last position'
                                        : `Tracking · ${Math.round(status?.fixRate ?? 0)} fixes/s · ${Math.round(status?.latencyMs ?? 0)} ms`}
                                </p>
                            )}
                            <VoiceAssistant surroundings={surroundings} onGoTo={goTo} />
                            <div className="ns-ar-actions">
                                <button type="button" className="ns-ar-button is-quiet" onClick={() => stop()}>End</button>
                                {cameras.length > 1 && (
                                    <select className="ns-ar-button is-quiet" aria-label="Camera"
                                        onChange={(event) => session.current?.useCamera(event.target.value).catch((reason: Error) => stop(reason.message))}>
                                        {cameras.map((camera, index) => (
                                            <option key={camera.deviceId} value={camera.deviceId}>{camera.label || `Camera ${index + 1}`}</option>
                                        ))}
                                    </select>
                                )}
                                <button type="button" className="ns-ar-button" onClick={() => setShowPlaces(true)}>Places</button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {stage !== 'guide' && (
                <div className="ns-ar-setup">
                    <header>
                        <a href={`?view=demo&scene=${encodeURIComponent(scene.id)}`}>← 3D viewer</a>
                        <h1>Find your way in {scene.name}</h1>
                        <p>
                            Point the camera at the room and it works out where you are from what it sees.
                            There is no start point to set. Then ask for a place in your own words.
                        </p>
                    </header>

                    <section className="ns-ar-examples" aria-label="What you can ask">
                        <h2>Try asking</h2>
                        <ul>
                            <li>“Take me to the stage”</li>
                            <li>“Where is the nearest exit?”</li>
                            <li>“How far is the control room?”</li>
                            <li>“What’s around me?”</li>
                        </ul>
                        <p>
                            {geminiReady
                                ? 'Answered from the map on this computer, with a model for anything unusual.'
                                : 'Answered from the map on this computer. Nothing you ask leaves it.'}
                        </p>
                    </section>

                    <footer>
                        {message && <p className="ns-ar-error" role="alert">{message}</p>}
                        <button type="button" className="ns-ar-button" disabled={stage === 'starting'} onClick={begin}>
                            {stage === 'starting' ? 'Opening the camera…' : 'Start the camera'}
                        </button>
                        <p>
                            The position finder must be running: <code>npm run locate</code> in
                            {' '}<code>frontend/namma-space</code>. Pictures stay on this computer.
                        </p>
                        <p>Look up often and watch for steps and people.</p>
                    </footer>
                </div>
            )}
        </main>
    );
}
