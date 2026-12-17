import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { publicDefaultScene, scenesById, sceneOptions } from './config/sceneCatalog';
import { ViewerCanvas } from './components/ViewerCanvas';
import { SELECT_SCENE_EVENT } from './components/ScenePatcher';
import { LoadingScreen } from './components/LoadingScreen';
import { ErrorScreen } from './components/ErrorScreen';
import { NavigationBar } from './components/NavigationBar';
import { RoomInfoCard } from './components/RoomInfoCard';
import { EditorPanel } from './components/EditorPanel';
import { VerticalControls } from './components/VerticalControls';
import { PoiSearch } from './components/PoiSearch';
import { VenueCalibration } from './components/VenueCalibration';
import type { CalibrationPoint } from './components/VenueCalibration';
import { PathRecorder } from './components/PathRecorder';
import { WalkControls } from './components/WalkControls';
import { FLOOR_PICK_EVENT, WALK_EVENT } from './controls/FirstPersonControls';
import type { FloorPickEventDetail, WalkEventDetail } from './controls/FirstPersonControls';
import { loadWalkableGrid } from './navigation/walkableGrid';
import type { WalkableGrid } from './navigation/walkableGrid';
import { arLink, supportsAr } from './ar/places';
import { PlaceSearch } from './search/PlaceSearch';
import { favouredPathTo, favouredPois, followFavouredPath, pathLength, readFavouredPaths, saveFavouredPaths, withFavouredPath } from './navigation/favouredPaths';
import type { FavouredPath, FavouredPaths } from './navigation/favouredPaths';
import { decodeNavGrid } from './navigation/navGrid';
import type { NavGrid, NavGridJson } from './navigation/navGrid';
import { planRoute, worldToFloorMap } from './navigation/routePlanner';
import type { FloorMapTransform, NavigationPolygon, RouteNavigationConfig, SceneTransform, Vec3Tuple, VenuePoi } from './types/scene';

export interface ExistingViewerProps {
    onBackToWorkbench?: () => void;
}

const outlineColorStorageKey = 'nammaspace:poi-outline-colors-v1';
const legacyPlayroomColorKey = 'nammaspace:playroom-poi-outline-colors-v1';
const noFavouredPaths: FavouredPath[] = [];
const emptyCalibrationPoints: CalibrationPoint[] = [];
/** Place list, place markers and coordinate calibration are for setting up a scene: add `&tools` to the link to see them. */
const showVenueTools = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('tools');
function readOutlineColors(): Record<string, string> {
    try {
        const legacy: unknown = JSON.parse(localStorage.getItem(legacyPlayroomColorKey) || '{}');
        const current: unknown = JSON.parse(localStorage.getItem(outlineColorStorageKey) || '{}');
        const saved = { ...(legacy && typeof legacy === 'object' && !Array.isArray(legacy) ? legacy : {}),
            ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}) };
        return Object.fromEntries(Object.entries(saved).filter(([, color]) =>
            typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))) as Record<string, string>;
    } catch { return {}; }
}

function calibrationPolygons(points: CalibrationPoint[], role: 'walkable' | 'obstacle', navigation: RouteNavigationConfig): NavigationPolygon[] {
    const groups = new Map<string, CalibrationPoint[]>();
    points.filter((point) => point.role === role).forEach((point) => {
        const key = point.name.trim().toLocaleLowerCase();
        groups.set(key, [...(groups.get(key) ?? []), point]);
    });
    return [...groups.entries()].flatMap(([name, vertices]) => {
        if (vertices.length < 3) return [];
        const projected = vertices.map((vertex) => worldToFloorMap(navigation, vertex.position));
        if (projected.some((point) => !point)) return [];
        return [{ id: `${role}-${name || crypto.randomUUID()}`, points: projected as [number, number][] }];
    });
}

export const App: React.FC<ExistingViewerProps> = ({ onBackToWorkbench }) => {
    // Resolve links against the same allowed catalog used by the scene selector.
    const [activeSceneId, setActiveSceneId] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const sceneParam = params.get('scene');
            if (sceneParam && Object.hasOwn(scenesById, sceneParam)) {
                return sceneParam;
            }
        }
        return publicDefaultScene.id;
    });

    const scene = useMemo(() => scenesById[activeSceneId] ?? publicDefaultScene, [activeSceneId]);
    const [editorTransform, setEditorTransform] = useState<SceneTransform | null>(null);
    const [isEditorOpen, setIsEditorOpen] = useState(false);
    const displayedScene = useMemo(
        () => editorTransform ? { ...scene, transform: editorTransform } : scene,
        [scene, editorTransform]
    );

    const [isLoading, setIsLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [progress, setProgress] = useState<number | null>(null);
    const [retryKey, setRetryKey] = useState<number>(0);
    const [isInfoOpen, setIsInfoOpen] = useState<boolean>(false);
    const [isPointerLocked, setIsPointerLocked] = useState<boolean>(false);
    const [selectedPoi, setSelectedPoi] = useState<VenuePoi | null>(null);
    const [poiOutlineColors, setPoiOutlineColors] = useState<Record<string, string>>(readOutlineColors);
    useEffect(() => { localStorage.setItem(outlineColorStorageKey, JSON.stringify(poiOutlineColors)); }, [poiOutlineColors]);
    const [routeWorldPoints, setRouteWorldPoints] = useState<Vec3Tuple[]>([]);
    const [loadedGrid, setLoadedGrid] = useState<{ sceneId: string; grid: WalkableGrid } | null>(null);
    const [wallsEnabled, setWallsEnabled] = useState(true);
    const [walkPickActive, setWalkPickActive] = useState(false);
    const [isWalking, setIsWalking] = useState(false);
    const [walkMessage, setWalkMessage] = useState('');
    // The map was built for the saved transform, so it no longer fits once the editor moves the scene
    const walkable = loadedGrid?.sceneId === scene.id && !editorTransform ? loadedGrid.grid : null;
    useEffect(() => {
        if (!scene.walkableMap) return;
        const abort = new AbortController();
        loadWalkableGrid(scene.walkableMap, abort.signal)
            .then((grid) => setLoadedGrid({ sceneId: scene.id, grid }))
            .catch((reason) => { if (!abort.signal.aborted) console.warn('Walkable map unavailable:', reason); });
        return () => abort.abort();
    }, [scene]);
    const [routeSummary, setRouteSummary] = useState<{ distance: number; instruction: string } | null>(null);
    const [navGrid, setNavGrid] = useState<NavGrid | null>(null);
    const [calibrationMap, setCalibrationMap] = useState<FloorMapTransform | null>(null);
    const [calibrationBoxHeight, setCalibrationBoxHeight] = useState<number | null>(null);
    const [calibrationActive, setCalibrationActive] = useState(false);
    const [calibrationPointsByScene, setCalibrationPointsByScene] = useState<Record<string, CalibrationPoint[]>>({});
    const calibrationPoints = calibrationPointsByScene[scene.id] ?? emptyCalibrationPoints;
    const handleCalibrationPointsChange = useCallback((sourceSceneId: string, points: CalibrationPoint[]) => {
        setCalibrationPointsByScene((current) => current[sourceSceneId] === points
            ? current : { ...current, [sourceSceneId]: points });
    }, []);
    const runtimeNavigation = useMemo<RouteNavigationConfig | undefined>(() => {
        const configured = scene.routeNavigation;
        if (scene.id !== 'playroom' || !configured || !calibrationMap) return configured;
        const withMap = { ...configured, map: calibrationMap };
        const walkableAreas = calibrationPolygons(calibrationPoints, 'walkable', withMap);
        const obstacles = calibrationPolygons(calibrationPoints, 'obstacle', withMap);
        return { ...withMap, walkableAreas, obstacles, enabled: walkableAreas.length > 0 };
    }, [calibrationMap, calibrationPoints, scene]);
    const selectedIsCurrentDraft = selectedPoi?.coordinateStatus === 'draft' &&
        selectedPoi.id.startsWith(`${scene.id}-draft-`);
    const showDraftFloorOutline = selectedIsCurrentDraft && !selectedPoi?.draftOutline;
    const selectedOutlineColor = selectedIsCurrentDraft
        ? poiOutlineColors[selectedPoi.id] ?? '#00e5ff' : null;
    const draftPois = useMemo<VenuePoi[]>(() => calibrationPoints
        .filter((point) => point.sceneId === scene.id && point.role === 'poi')
        .map((point) => ({
            id: `${scene.id}-draft-${point.id}`,
            name: point.name,
            category: point.category?.trim() || 'Uncategorized',
            viewerPosition: [...point.position] as Vec3Tuple,
            draftOutline: point.outline?.map((corner) => [...corner] as Vec3Tuple),
            floorMapPosition: runtimeNavigation ? worldToFloorMap(runtimeNavigation, point.position) : null,
            viewpoint: null,
            coordinateStatus: 'draft'
        })), [calibrationPoints, runtimeNavigation, scene.id]);
    const viewerScene = useMemo(() => ({
        ...displayedScene,
        routeNavigation: runtimeNavigation,
        // Visitors only see a marker for the place they searched for
        pois: !showVenueTools ? (selectedPoi ? [selectedPoi] : []) : draftPois.length
            ? [...(displayedScene.pois ?? []).filter((poi) => poi.coordinateStatus !== 'placeholder'), ...draftPois]
            : displayedScene.pois
    }), [displayedScene, draftPois, runtimeNavigation, selectedPoi]);
    const [favouredByScene, setFavouredByScene] = useState<FavouredPaths>(readFavouredPaths);
    useEffect(() => { saveFavouredPaths(favouredByScene); }, [favouredByScene]);
    const favouredPaths = favouredByScene[scene.id] ?? noFavouredPaths;
    const selectedPath = selectedPoi && favouredPathTo(favouredPaths, selectedPoi);
    const searchablePois = useMemo(() => {
        const measured = (scene.pois ?? []).filter((poi) => poi.coordinateStatus === 'verified' && poi.viewerPosition);
        return [...favouredPois(favouredPaths, measured), ...measured];
    }, [favouredPaths, scene.pois]);
    /** Scene units per metre; scenes without a walkable map are judged by their eye height. */
    const unit = walkable?.unitsPerMetre ?? scene.navigation.eyeHeight / 1.6;
    const toFloor = useCallback((eye: Vec3Tuple): Vec3Tuple =>
        [eye[0], walkable ? walkable.floorY(eye[0], eye[2]) : eye[1] - scene.navigation.eyeHeight, eye[2]], [scene.navigation.eyeHeight, walkable]);
    const saveFavouredPath = useCallback((name: string, position: Vec3Tuple, points: Vec3Tuple[]) => {
        setFavouredByScene((current) => ({
            ...current,
            [scene.id]: withFavouredPath(current[scene.id] ?? [], { id: `favoured-${crypto.randomUUID()}`, name, position, points })
        }));
    }, [scene.id]);
    const [poiPickMode, setPoiPickMode] = useState(false);
    const [poiPickDistance, setPoiPickDistance] = useState(2);
    const [poiPickPosition, setPoiPickPosition] = useState<Vec3Tuple | null>(null);
    const updateCalibrationMap = useCallback((map: FloorMapTransform | null) => setCalibrationMap(map), []);
    const updateCalibrationActive = useCallback((active: boolean) => setCalibrationActive(active), []);
    useEffect(() => {
        setSelectedPoi((current) => current?.coordinateStatus === 'draft'
            ? draftPois.find((poi) => poi.id === current.id) ?? null
            : current?.coordinateStatus === 'placeholder' && draftPois.length ? null : current);
    }, [draftPois]);

    useEffect(() => {
        if (!scene.navGridUrl) {
            setNavGrid(null);
            return;
        }
        let cancelled = false;
        fetch(scene.navGridUrl)
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json() as Promise<NavGridJson>;
            })
            .then((json) => {
                if (!cancelled) setNavGrid(decodeNavGrid(json));
            })
            .catch(() => {
                if (!cancelled) setNavGrid(null);
            });
        return () => { cancelled = true; };
    }, [scene.navGridUrl]);

    const handleSelectScene = useCallback((newId: string, updateUrl = true) => {
        if (Object.hasOwn(scenesById, newId) && newId !== activeSceneId) {
            setIsLoading(true);
            setProgress(null);
            setError(null);
            setActiveSceneId(newId);
            setEditorTransform(null);
            setIsEditorOpen(false);
            setSelectedPoi(null);
            setRouteWorldPoints([]);
            setWalkPickActive(false);
            setWalkMessage('');
            setRouteSummary(null);
            setNavGrid(null);
            setCalibrationMap(null);
            setCalibrationBoxHeight(null);
            setCalibrationActive(false);
            setPoiPickMode(false);
            setPoiPickPosition(null);
            setRetryKey((prev) => prev + 1);

            if (updateUrl) {
                const url = new URL(window.location.href);
                url.searchParams.set('scene', newId);
                window.history.pushState({}, '', url.toString());
            }
        }
    }, [activeSceneId]);

    // The patch tool opens another room to copy from, then comes back
    useEffect(() => {
        const onSelectScene = (event: Event) => handleSelectScene((event as CustomEvent<string>).detail);
        window.addEventListener(SELECT_SCENE_EVENT, onSelectScene);
        return () => window.removeEventListener(SELECT_SCENE_EVENT, onSelectScene);
    }, [handleSelectScene]);

    useEffect(() => {
        const onPopState = () => {
            const requested = new URLSearchParams(window.location.search).get('scene');
            handleSelectScene(requested && Object.hasOwn(scenesById, requested) ? requested : publicDefaultScene.id, false);
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, [handleSelectScene]);

    useEffect(() => {
        const handlePointerLockEvent = (e: Event) => {
            const detail = (e as CustomEvent)?.detail;
            setIsPointerLocked(Boolean(detail?.isLocked));
        };

        window.addEventListener('nammaspace:pointerlock', handlePointerLockEvent);
        return () => {
            window.removeEventListener('nammaspace:pointerlock', handlePointerLockEvent);
        };
    }, []);

    const handleLoaded = useCallback(() => {
        setIsLoading(false);
        setError(null);
    }, []);

    const handleError = useCallback((errorMessage: string) => {
        setIsLoading(false);
        setError(errorMessage);
    }, []);

    const handleProgress = useCallback((prog: number | null) => {
        setProgress(prog);
    }, []);

    const handleRetry = useCallback(() => {
        setError(null);
        setIsLoading(true);
        setProgress(null);
        setRetryKey((prev) => prev + 1);
    }, []);

    const toggleInfo = useCallback(() => {
        setIsInfoOpen((prev) => !prev);
    }, []);

    const closeInfo = useCallback(() => {
        setIsInfoOpen(false);
    }, []);

    const toggleEditor = useCallback(() => {
        if (!isEditorOpen && document.pointerLockElement) document.exitPointerLock();
        setIsEditorOpen((open) => !open);
        setIsInfoOpen(false);
    }, [isEditorOpen]);

    const handleReset = useCallback(() => {
        window.dispatchEvent(
            new CustomEvent('nammaspace:reset', {
                detail: {
                    position: scene.camera.position,
                    lookAt: scene.camera.lookAt,
                },
            })
        );
    }, [scene.camera.position, scene.camera.lookAt]);

    const handleExploreClick = useCallback(() => {
        const canvas = document.querySelector('canvas');
        if (canvas && document.pointerLockElement !== canvas) {
            canvas.requestPointerLock();
        }
    }, []);

    const stopNavigation = useCallback(() => {
        setRouteWorldPoints([]);
        setRouteSummary(null);
    }, []);

    const startWalk = useCallback((points: Vec3Tuple[]) => {
        setIsWalking(true);
        setRouteWorldPoints(points);
        window.dispatchEvent(new CustomEvent<WalkEventDetail>(WALK_EVENT, {
            detail: {
                points,
                onEnd: () => {
                    setIsWalking(false);
                    setRouteWorldPoints([]);
                }
            }
        }));
    }, []);

    const walkToPixel = useCallback((x: number, y: number) => {
        if (!walkable) return;
        window.dispatchEvent(new CustomEvent<FloorPickEventDetail>(FLOOR_PICK_EVENT, {
            detail: {
                x, y,
                onPick: (point, camera) => {
                    const route = point && walkable.route(camera, point);
                    if (!route || route.points.length < 2) {
                        setWalkMessage('No walkable floor there. Click a point on the floor.');
                        return;
                    }
                    setWalkMessage(`Walking ${route.metres.toFixed(1)} m`);
                    startWalk(route.points);
                }
            }
        }));
    }, [startWalk, walkable]);

    /** Gives the recorded path from where the visitor is now, or returns false when the place has none. */
    const withFavouredRoute = useCallback((destination: VenuePoi, use: (points: Vec3Tuple[]) => void) => {
        const path = favouredPathTo(favouredPaths, destination);
        if (!path) return false;
        window.dispatchEvent(new CustomEvent('nammaspace:camera-position-request', {
            detail: {
                onPosition: (position: Vec3Tuple) => use(followFavouredPath(path.points, position, unit,
                    (from, to) => walkable?.route(from, to)?.points ?? null))
            }
        }));
        return true;
    }, [favouredPaths, unit, walkable]);

    const calculateRoute = useCallback((destination: VenuePoi) => {
        if (withFavouredRoute(destination, (points) => {
            setRouteWorldPoints(points);
            setWalkMessage(`${destination.name}: favoured path, about ${(pathLength(points) / unit).toFixed(1)} m`);
        })) return;
        if (walkable && destination.viewerPosition) {
            const target = destination.viewerPosition;
            window.dispatchEvent(new CustomEvent('nammaspace:camera-position-request', {
                detail: {
                    onPosition: (position: Vec3Tuple) => {
                        const route = walkable.route(position, target);
                        setRouteWorldPoints(route?.points ?? []);
                        setWalkMessage(route ? `${destination.name}: about ${route.metres.toFixed(1)} m` : `No walkable route to ${destination.name}.`);
                    }
                }
            }));
            return;
        }
        if (!runtimeNavigation?.enabled || !destination.floorMapPosition) {
            setRouteWorldPoints([]);
            setRouteSummary(null);
            return;
        }
        window.dispatchEvent(new CustomEvent('nammaspace:camera-position-request', {
            detail: {
                onPosition: (position: Vec3Tuple) => {
                    const result = planRoute(runtimeNavigation, position, destination.floorMapPosition!);
                    setRouteWorldPoints(result.plan?.worldPoints ?? []);
                    setRouteSummary(null);
                }
            }
        }));
    }, [runtimeNavigation, unit, walkable, withFavouredRoute]);

    useEffect(() => {
        // A favoured path stays as recorded; planning again on the way could cut off part of it
        if (isWalking || routeWorldPoints.length < 2 || !selectedPoi || selectedPath) return;
        const hasPlayroomRoute = scene.id === 'playroom' && Boolean(selectedPoi.floorMapPosition && runtimeNavigation?.enabled);
        if (!walkable && !hasPlayroomRoute) return;
        const timer = window.setInterval(() => calculateRoute(selectedPoi), 800);
        return () => window.clearInterval(timer);
    }, [calculateRoute, isWalking, routeWorldPoints.length, runtimeNavigation?.enabled, scene.id, selectedPath, selectedPoi, walkable]);

    const handleSelectPoi = useCallback((poi: VenuePoi) => {
        setSelectedPoi(poi);
        setRouteWorldPoints([]);
        setRouteSummary(null);
        if (document.pointerLockElement) document.exitPointerLock();
        if (!poi.viewerPosition) return;

        if (walkable || favouredPathTo(favouredPaths, poi)) {
            calculateRoute(poi);
            return;
        }
        if (scene.id === 'playroom' && poi.floorMapPosition) {
            calculateRoute(poi);
            return;
        }
        if (scene.id === 'playroom') return;
        if (poi.viewpoint && poi.coordinateStatus === 'verified') window.dispatchEvent(new CustomEvent('nammaspace:reset', { detail: poi.viewpoint }));
    }, [calculateRoute, favouredPaths, scene.id, walkable]);

    const pathRecorder = (
        <PathRecorder
            key={`recorder-${scene.id}`}
            unit={unit}
            toFloor={toFloor}
            onSave={saveFavouredPath}
            selectedPath={selectedPath?.name ?? null}
            onDelete={() => {
                if (!selectedPath) return;
                setFavouredByScene((current) => ({ ...current, [scene.id]: (current[scene.id] ?? []).filter((path) => path.id !== selectedPath.id) }));
                setSelectedPoi(null);
                setWalkMessage('');
                stopNavigation();
            }}
        />
    );

    const handleFlyToPoi = useCallback((poi: VenuePoi) => {
        if (poi.viewpoint && poi.coordinateStatus === 'verified') {
            window.dispatchEvent(new CustomEvent('nammaspace:reset', { detail: poi.viewpoint }));
        }
    }, []);

    return (
        <main className="ns-app-root">
            {/* PlayCanvas Spatial Digital Twin Viewer */}
            <ViewerCanvas
                key={`${activeSceneId}-${retryKey}`}
                scene={viewerScene}
                navGrid={navGrid}
                selectedPoiId={selectedPoi?.id ?? null}
                selectedOutlineColor={selectedOutlineColor}
                onSelectPoi={handleSelectPoi}
                routeWorldPoints={routeWorldPoints}
                navigationDebug={false}
                calibrationMap={calibrationActive || showDraftFloorOutline ? calibrationMap : null}
                calibrationBoxHeight={calibrationActive ? calibrationBoxHeight : null}
                calibrationPoints={calibrationActive || showDraftFloorOutline ? calibrationPoints : []}
                poiPickMode={calibrationActive && poiPickMode}
                poiPickDistance={poiPickDistance}
                onPoiPick={setPoiPickPosition}
                walkable={walkable}
                wallsEnabled={wallsEnabled}
                onWalkPick={walkPickActive && walkable ? walkToPixel : null}
                onLoaded={handleLoaded}
                onError={handleError}
                onProgress={handleProgress}
            />

            {/* Minimal HUD overlay */}
            <NavigationBar
                onBackToWorkbench={onBackToWorkbench}
                onToggleEditor={toggleEditor}
                isEditorOpen={isEditorOpen}
                onReset={handleReset}
                onToggleInfo={toggleInfo}
                isInfoOpen={isInfoOpen}
                currentSceneId={activeSceneId}
                sceneOptions={sceneOptions}
                onSelectScene={handleSelectScene}
            />

            {!showVenueTools && !isLoading && !error && searchablePois.length > 0 && <PlaceSearch
                key={`places-${scene.id}`}
                pois={searchablePois}
                selectedPoi={selectedPoi}
                onSelect={handleSelectPoi}
                onClear={() => { setSelectedPoi(null); setWalkMessage(''); stopNavigation(); }}
            />}

            {showVenueTools && <PoiSearch
                key={`poi-${scene.id}`}
                scene={viewerScene}
                selectedPoi={selectedPoi}
                outlineColor={selectedOutlineColor}
                draftMapReady={Boolean(calibrationMap)}
                routeSummary={routeSummary}
                onOutlineColorChange={(color) => {
                    if (selectedPoi && /^#[0-9a-f]{6}$/i.test(color))
                        setPoiOutlineColors((current) => ({ ...current, [selectedPoi.id]: color }));
                }}
                onSelect={handleSelectPoi}
                onFlyTo={handleFlyToPoi}
                onClear={() => { setSelectedPoi(null); setWalkMessage(''); stopNavigation(); }}
            />}

            {showVenueTools && <VenueCalibration key={`calibration-${scene.id}`} sceneId={scene.id} sceneName={scene.name}
                onMapChange={updateCalibrationMap} onBoxHeightChange={setCalibrationBoxHeight}
                onPointsChange={handleCalibrationPointsChange} onActiveChange={(active) => {
                    updateCalibrationActive(active);
                    if (!active) setPoiPickMode(false);
                }} selectedPoi={selectedPoi} pickMode={poiPickMode} onPickModeChange={setPoiPickMode}
                pickDistance={poiPickDistance} onPickDistanceChange={setPoiPickDistance}
                pickedPosition={poiPickPosition} onClearPickedPosition={() => setPoiPickPosition(null)} />}

            {/* Room Information drawer */}
            <RoomInfoCard
                scene={scene}
                isOpen={isInfoOpen}
                onClose={closeInfo}
            />

            {isEditorOpen && (
                <EditorPanel
                    scene={scene}
                    transform={displayedScene.transform}
                    onTransformChange={setEditorTransform}
                    onReset={() => setEditorTransform(null)}
                    onClose={() => setIsEditorOpen(false)}
                />
            )}

            {/* Up/down buttons, available in every scene */}
            {!isLoading && !error && <VerticalControls />}

            {!isLoading && !error && walkable && (
                <WalkControls
                    wallsEnabled={wallsEnabled}
                    onWallsChange={setWallsEnabled}
                    pickActive={walkPickActive}
                    onPickChange={(active) => {
                        if (active && document.pointerLockElement) document.exitPointerLock();
                        setWalkPickActive(active);
                        setWalkMessage(active ? 'Click the floor to walk there.' : '');
                    }}
                    routeReady={Boolean(selectedPoi) && routeWorldPoints.length > 1 && !isWalking}
                    onWalkRoute={() => {
                        // Start from where the visitor is now, not from where they searched
                        if (!selectedPoi || !withFavouredRoute(selectedPoi, startWalk)) startWalk(routeWorldPoints);
                    }}
                    message={walkMessage}
                    arHref={supportsAr(scene) ? arLink(scene.id, scene.pois?.find((poi) => poi.id === selectedPoi?.id)?.id) : null}
                >
                    {pathRecorder}
                </WalkControls>
            )}

            {!isLoading && !error && !walkable && <div className="ns-walk-controls">{pathRecorder}</div>}

            {/* Subtle "Click to explore" navigation hint */}
            {!isLoading && !error && !isPointerLocked && !walkPickActive && !isWalking && (
                <div
                    className="ns-explore-prompt"
                    onClick={handleExploreClick}
                    role="button"
                    tabIndex={0}
                    aria-label="Click to explore spatial scene"
                >
                    <span className="ns-prompt-pill">Click to enter FPS look (or drag to look)</span>
                    <span className="ns-prompt-keys">WASD to walk · Space/E up · Q/C down · Shift to sprint · Esc to exit</span>
                </div>
            )}

            {/* Loading experience */}
            {isLoading && !error && (
                <LoadingScreen progress={progress} />
            )}

            {/* Error fallback state */}
            {error && (
                <ErrorScreen
                    message={error}
                    onRetry={handleRetry}
                />
            )}
        </main>
    );
};

export default App;
