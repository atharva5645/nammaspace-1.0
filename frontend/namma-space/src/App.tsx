import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { publicDefaultScene, scenesById, sceneOptions } from './config/sceneCatalog';
import { ViewerCanvas } from './components/ViewerCanvas';
import { LoadingScreen } from './components/LoadingScreen';
import { ErrorScreen } from './components/ErrorScreen';
import { NavigationBar } from './components/NavigationBar';
import { RoomInfoCard } from './components/RoomInfoCard';
import { EditorPanel } from './components/EditorPanel';
import { VerticalControls } from './components/VerticalControls';
import { PoiSearch } from './components/PoiSearch';
import { VenueCalibration } from './components/VenueCalibration';
import type { CalibrationPoint } from './components/VenueCalibration';
import { decodeNavGrid } from './navigation/navGrid';
import type { NavGrid, NavGridJson } from './navigation/navGrid';
import { planRoute, worldToFloorMap } from './navigation/routePlanner';
import type { FloorMapTransform, NavigationPolygon, RouteNavigationConfig, SceneTransform, Vec3Tuple, VenuePoi } from './types/scene';

export interface ExistingViewerProps {
    onBackToWorkbench?: () => void;
}

const outlineColorStorageKey = 'nammaspace:poi-outline-colors-v1';
const legacyPlayroomColorKey = 'nammaspace:playroom-poi-outline-colors-v1';
const emptyCalibrationPoints: CalibrationPoint[] = [];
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
        pois: draftPois.length
            ? [...(displayedScene.pois ?? []).filter((poi) => poi.coordinateStatus !== 'placeholder'), ...draftPois]
            : displayedScene.pois
    }), [displayedScene, draftPois, runtimeNavigation]);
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

    const calculateRoute = useCallback((destination: VenuePoi) => {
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
    }, [runtimeNavigation]);

    useEffect(() => {
        const hasPlayroomRoute = scene.id === 'playroom' && Boolean(selectedPoi?.floorMapPosition && runtimeNavigation?.enabled);
        if (routeWorldPoints.length < 2 || !hasPlayroomRoute || !selectedPoi) return;
        const timer = window.setInterval(() => calculateRoute(selectedPoi), 800);
        return () => window.clearInterval(timer);
    }, [calculateRoute, routeWorldPoints.length, runtimeNavigation?.enabled, scene.id, selectedPoi]);

    const handleSelectPoi = useCallback((poi: VenuePoi) => {
        setSelectedPoi(poi);
        setRouteWorldPoints([]);
        setRouteSummary(null);
        if (document.pointerLockElement) document.exitPointerLock();
        if (!poi.viewerPosition) return;

        if (scene.id === 'playroom' && poi.floorMapPosition) {
            calculateRoute(poi);
            return;
        }
        if (scene.id === 'playroom') return;
        if (poi.viewpoint && poi.coordinateStatus === 'verified') window.dispatchEvent(new CustomEvent('nammaspace:reset', { detail: poi.viewpoint }));
    }, [calculateRoute, scene.id]);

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

            {!scene.environmentOnly && <PoiSearch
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
                onClear={() => { setSelectedPoi(null); stopNavigation(); }}
            />}

            {!scene.environmentOnly && <VenueCalibration key={`cal-${scene.id}`} sceneId={scene.id} sceneName={scene.name}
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

            {/* Subtle "Click to explore" navigation hint */}
            {!isLoading && !error && !isPointerLocked && (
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
