import { useEffect, useMemo, useRef, useState } from 'react';
import { renderSVG } from 'uqr';

import './ar-navigation.css';
import { availableScenes, scenesById } from '../config/sceneCatalog';
import { loadWalkableGrid } from '../navigation/walkableGrid';
import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneConfig } from '../types/scene';

import { describeSide, formatMetres } from './arMath';
import { ArSession, detectSupport } from './ArSession';
import type { ArStatus, ArSupport, CameraFacing, TrackingMode } from './ArSession';
import { CameraLocating } from './cameraLocating';
import { FloorMap } from './FloorMap';
import { PlaceList } from './PlaceList';
import { arLink, arPlaces, landmarksFrom, supportsAr } from './places';
import type { ArPlace } from './places';

type Stage = 'setup' | 'starting' | 'align' | 'guide';
type Picker = 'start' | 'landmark' | 'target' | null;

/** Opened with ?view=ar&scene=<id>, and optionally &to=<place> and &at=<place where the person stands>. */
export default function ArNavigation() {
    const requested = new URLSearchParams(window.location.search).get('scene');
    const scene = requested
        ? (Object.hasOwn(scenesById, requested) ? scenesById[requested] : undefined)
        : availableScenes.find(supportsAr);
    const [grid, setGrid] = useState<WalkableGrid | null>(null);
    const [support, setSupport] = useState<ArSupport | null>(null);
    const [error, setError] = useState('');
    const ready = scene && supportsAr(scene);

    useEffect(() => {
        if (!ready) return;
        const abort = new AbortController();
        loadWalkableGrid(scene.walkableMap!, abort.signal).then(setGrid, () => {
            if (!abort.signal.aborted) setError('The map of this space could not be loaded. Check the connection and reload the page.');
        });
        detectSupport().then((found) => {
            if (!abort.signal.aborted) setSupport(found);
        });
        return () => abort.abort();
    }, [ready, scene]);

    if (!ready || error) {
        return (
            <main className="ns-ar-notice" role="alert">
                <h1>AR navigation is not available here</h1>
                <p>{error || 'This space needs a walkable map and at least two verified places first.'}</p>
                <a className="ns-ar-button" href={scene ? `?view=demo&scene=${encodeURIComponent(scene.id)}` : '?view=demo'}>Open the 3D viewer</a>
            </main>
        );
    }
    if (!grid || !support) return <div className="ns-app-loading">Loading the map…</div>;
    return <ArGuide scene={scene} grid={grid} support={support} />;
}

function ArGuide({ scene, grid, support }: { scene: SceneConfig; grid: WalkableGrid; support: ArSupport }) {
    const places = useMemo(() => arPlaces(scene, grid), [scene, grid]);
    const fromLink = (key: string) => {
        const id = new URLSearchParams(window.location.search).get(key);
        return places.find(({ poi }) => poi.id === id) ?? null;
    };
    const [target, setTarget] = useState<ArPlace | null>(() => fromLink('to'));
    const [start, setStart] = useState<ArPlace | null>(() => fromLink('at'));
    const [chosenLandmark, setChosenLandmark] = useState<ArPlace | null>(null);
    const landmarks = useMemo(() => (start ? landmarksFrom(places, start, grid) : []), [places, start, grid]);
    const landmark = chosenLandmark && landmarks.includes(chosenLandmark) ? chosenLandmark : landmarks[0] ?? null;

    const [stage, setStage] = useState<Stage>('setup');
    const [picker, setPicker] = useState<Picker>(null);
    const [mode, setMode] = useState<TrackingMode | null>(null);
    const [status, setStatus] = useState<ArStatus | null>(null);
    const [message, setMessage] = useState('');
    const [facing, setFacing] = useState<CameraFacing>('me');
    const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
    const laptop = support === 'laptop';
    // A canvas cannot be used again after its session ends, so every run gets a new one
    const [run, setRun] = useState(0);
    const session = useRef<ArSession | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    const overlay = useRef<HTMLDivElement>(null);

    useEffect(() => () => {
        session.current?.destroy();
        session.current = null;
    }, []);

    const stop = (reason = '') => {
        const ending = session.current;
        session.current = null;
        ending?.destroy();
        setStage('setup');
        setPicker(null);
        setStatus(null);
        setMode(null);
        setMessage(reason);
        setRun((count) => count + 1);
    };

    // Nothing may be awaited before `start`: phones only grant camera and motion access inside the tap
    const begin = async () => {
        if (!target || (!laptop && !start) || support === 'none' || support === 'insecure') return;
        setMessage('');
        setStage('starting');
        let current: ArSession | null = null;
        try {
            current = new ArSession(canvas.current!, video.current!, grid, scene, laptop ? facing : null);
            session.current = current;
            current.onStatus = setStatus;
            current.onEnd = stop;
            current.goTo(target.poi);
            const started = laptop ? await current.startLaptop() : await current.start(support, overlay.current!);
            if (session.current !== current) return;
            setMode(started);
            setStage(laptop ? 'guide' : 'align');
            if (laptop) setCameras(await CameraLocating.cameras());
        } catch (reason) {
            if (session.current === current) stop(reason instanceof Error ? reason.message : 'AR could not start.');
        }
    };

    const setPosition = () => {
        if (!start || !landmark) return;
        if (session.current?.align(start.standing, landmark.position)) {
            setMessage('');
            setStage('guide');
        } else {
            setMessage('The phone has no direction yet. Move it a little and try again.');
        }
    };

    const pick = (place: ArPlace) => {
        if (picker === 'start') setStart(place);
        if (picker === 'landmark') setChosenLandmark(place);
        if (picker === 'target') {
            setTarget(place);
            session.current?.goTo(place.poi);
        }
        setPicker(null);
    };

    const guidance = status?.guidance;
    const arrived = guidance?.kind === 'arrived';
    const live = stage === 'align' || stage === 'guide';
    const canStart = support === 'world' || support === 'sensors' || laptop;
    const chosen = target && (laptop || start);

    let title = guidance?.text ?? 'Finding the route…';
    let detail = guidance ? `${target?.poi.name} · ${formatMetres(guidance.metres)} left` : '';
    if (status?.lost) {
        title = laptop ? 'Finding where you are…' : 'Tracking lost';
        detail = laptop
            ? 'Hold still for a moment. The camera needs to see walls, doors or seats, not only you.'
            : 'Point the phone at the room and move it slowly.';
    } else if (status?.noRoute) {
        title = 'No route found';
        detail = `The map has no walkable way to ${target?.poi.name}.`;
    } else if (arrived && target && status?.position) {
        detail = `${target.poi.name}: ${describeSide(status.position, status.heading, target.position)}`;
    }

    const phoneLink = <PhoneLink support={support} href={new URL(arLink(scene.id, target?.poi.id, start?.poi.id), window.location.href).href} />;

    return (
        <main className="ns-ar">
            <video ref={video} className={`ns-ar-video ${laptop && facing === 'me' ? 'is-inset' : ''}`} playsInline muted aria-hidden="true" />
            <canvas key={run} ref={canvas} className="ns-ar-canvas" aria-hidden="true" />

            <div ref={overlay} className="ns-ar-overlay">
                {stage === 'align' && !picker && (
                    <>
                        <div className="ns-ar-reticle" aria-hidden="true" />
                        <section className="ns-ar-card ns-ar-bottom" aria-label="Set your position">
                            <h2>Set your position</h2>
                            <dl className="ns-ar-sighting">
                                <div>
                                    <dt>Stand at</dt>
                                    <dd>{start?.poi.name}</dd>
                                    <dd><button type="button" aria-label="Change where you stand" onClick={() => setPicker('start')}>Change</button></dd>
                                </div>
                                <div>
                                    <dt>Point the circle at</dt>
                                    <dd>{landmark?.poi.name ?? 'Nothing far enough away'}</dd>
                                    <dd><button type="button" aria-label="Change what you point at" disabled={!landmark} onClick={() => setPicker('landmark')}>Change</button></dd>
                                </div>
                            </dl>
                            {landmark?.poi.photo && <img className="ns-ar-photo" src={landmark.poi.photo} alt={`What ${landmark.poi.name} looks like`} />}
                            {!landmark && <p>Every other place is too close to this one. Stand somewhere else.</p>}
                            {message && <p role="alert">{message}</p>}
                            <div className="ns-ar-actions">
                                <button type="button" className="ns-ar-button is-quiet" onClick={() => stop()}>End</button>
                                <button type="button" className="ns-ar-button" disabled={!landmark} onClick={setPosition}>Set position</button>
                            </div>
                        </section>
                    </>
                )}

                {stage === 'guide' && !picker && (
                    <>
                        <section className="ns-ar-card ns-ar-top" aria-label="Directions">
                            {guidance && !arrived && (
                                <svg className="ns-ar-direction" viewBox="0 0 48 48" aria-hidden="true" style={{ rotate: `${guidance.bearing}deg` }}>
                                    <path d="M24 5 39 41 24 33 9 41Z" />
                                </svg>
                            )}
                            <div>
                                <h2 role="status">{title}</h2>
                                {detail && <p>{detail}</p>}
                            </div>
                        </section>
                        <div className="ns-ar-bottom ns-ar-guide">
                            <FloorMap className="ns-ar-map" grid={grid} bounds={scene.bounds} position={status?.position ?? null} heading={status?.heading ?? 0} route={status?.route ?? []} target={target?.position ?? null} />
                            {mode === 'sensors' && !arrived && (
                                <p className="ns-ar-hint">Your position is estimated from your steps. If the arrows look wrong, stand at a listed place and fix it.</p>
                            )}
                            <div className="ns-ar-actions">
                                <button type="button" className="ns-ar-button is-quiet" onClick={() => stop()}>End</button>
                                {!laptop && <button type="button" className="ns-ar-button is-quiet" onClick={() => setStage('align')}>Fix position</button>}
                                {laptop && cameras.length > 1 && (
                                    <select className="ns-ar-button is-quiet" aria-label="Camera" onChange={(event) => session.current?.useCamera(event.target.value).catch((reason: Error) => stop(reason.message))}>
                                        {cameras.map((camera, index) => <option key={camera.deviceId} value={camera.deviceId}>{camera.label || `Camera ${index + 1}`}</option>)}
                                    </select>
                                )}
                                <button type="button" className="ns-ar-button" onClick={() => setPicker('target')}>{arrived ? 'Next place' : 'Change place'}</button>
                            </div>
                        </div>
                    </>
                )}

                {live && picker && (
                    <section className="ns-ar-card ns-ar-sheet">
                        <PlaceList
                            key={picker}
                            label={picker === 'start' ? 'Where are you standing?' : picker === 'landmark' ? 'What can you point at?' : 'Where do you want to go?'}
                            places={picker === 'landmark' ? landmarks : places}
                            selectedId={(picker === 'start' ? start : picker === 'landmark' ? landmark : target)?.poi.id ?? null}
                            onSelect={pick}
                        />
                        <button type="button" className="ns-ar-button is-quiet" onClick={() => setPicker(null)}>Back</button>
                    </section>
                )}
            </div>

            {!live && (
                <div className="ns-ar-setup">
                    <header>
                        <a href={`?view=demo&scene=${encodeURIComponent(scene.id)}`}>← 3D viewer</a>
                        <h1>Find your way in {scene.name}</h1>
                        <p>{laptop ? 'Carry the laptop through the space. Its camera finds where you are, and arrows lead the way.' : 'Arrows on the camera picture lead you to a place in this space.'}</p>
                    </header>
                    <PlaceList label="Where do you want to go?" places={places} selectedId={target?.poi.id ?? null} onSelect={setTarget} />
                    {laptop ? (
                        <fieldset className="ns-ar-facing">
                            <legend>Where does the camera point?</legend>
                            <label>
                                <input type="radio" name="facing" checked={facing === 'me'} onChange={() => setFacing('me')} />
                                <span>At me<small>Built-in webcam. You see the 3D scene ahead of you, and it moves as you walk.</small></span>
                            </label>
                            <label>
                                <input type="radio" name="facing" checked={facing === 'ahead'} onChange={() => setFacing('ahead')} />
                                <span>Where I walk<small>USB webcam facing forward. You see its live picture with arrows on it.</small></span>
                            </label>
                        </fieldset>
                    ) : <PlaceList label="Where are you now?" places={places} selectedId={start?.poi.id ?? null} onSelect={setStart} />}
                    <footer>
                        {message && <p className="ns-ar-error" role="alert">{message}</p>}
                        {canStart ? (
                            <>
                                <button type="button" className="ns-ar-button" disabled={!chosen || stage === 'starting'} onClick={begin}>
                                    {stage === 'starting' ? 'Opening the camera…' : chosen ? `Go to ${target.poi.name}` : laptop ? 'Choose a place to start' : 'Choose both places to start'}
                                </button>
                                <p>Look up often and watch for steps and people.</p>
                                {laptop && (
                                    <details>
                                        <summary>Use a phone instead</summary>
                                        {phoneLink}
                                    </details>
                                )}
                            </>
                        ) : phoneLink}
                    </footer>
                </div>
            )}
        </main>
    );
}

/** On a computer: hands the same trip over to a phone. Printed at a door, the code is a start point. */
function PhoneLink({ support, href }: { support: ArSupport; href: string }) {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    if (support === 'insecure' || local) {
        return (
            <p>
                {local ? 'A phone cannot open this localhost address.' : 'Phones only allow the camera on https pages.'}
                {' '}Run <code>npm run dev:phone</code>, open the <code>https</code> network address it prints, and scan the code shown there.
            </p>
        );
    }
    return (
        <div className="ns-ar-phone">
            <img src={`data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(href))}`} alt="QR code that opens this page on a phone" />
            <p>Scan this with your phone to start. The code keeps the places chosen above, so a printed copy also works as a start point.</p>
        </div>
    );
}
