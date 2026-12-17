import { Application, Entity } from '@playcanvas/react';
import { Camera, GSplat, Script } from '@playcanvas/react/components';
import { useSplat, useApp } from '@playcanvas/react/hooks';
import { DEVICETYPE_WEBGPU, DEVICETYPE_WEBGL2, Mat4, Quat, Vec3 } from 'playcanvas';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { FirstPersonControls } from '../controls/FirstPersonControls';
import type { CalibrationPoint } from './VenueCalibration';
import type { NavGrid } from '../navigation/navGrid';
import { floorMapToWorld } from '../navigation/routePlanner';
import type { ObjectTags3DDocument } from '../services/intakeApi';
import type { FloorMapTransform, RouteNavigationConfig, SceneConfig, SceneTransform, VenuePoi, Vec3Tuple } from '../types/scene';
import { colorForLabel } from '../workbench/tagColors';

const MIN_PIXEL_RATIO = 0.75;
const MAX_PIXEL_RATIO = 2;
const PIXEL_RATIO_STEP = 0.25;

/**
 * Adaptive render resolution. Starts sharp (up to 1.5x), then once per second checks
 * the frame rate: drops resolution when the GPU can't keep ~45 FPS, and raises it again
 * after a few seconds of steady ~58+ FPS. Fast GPUs get a crisp image, slow laptops stay smooth.
 */
function AdaptiveResolution() {
    const app = useApp();

    useEffect(() => {
        if (!app?.graphicsDevice) return;
        return startAdaptiveResolution(app);
    }, [app]);

    return null;
}

/** Runs the adaptive-resolution loop for an app; returns a cleanup function. */
function startAdaptiveResolution(app: NonNullable<ReturnType<typeof useApp>>): () => void {
    const device = app.graphicsDevice;

    const cap = () => Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    let ratio = Math.min(cap(), 1.5);
    let frames = 0;
    let last = performance.now();
    let goodSeconds = 0;
    let cooldown = 0;

    const apply = (next: number) => {
        next = Math.round(Math.max(MIN_PIXEL_RATIO, Math.min(cap(), next)) * 4) / 4;
        ratio = next;
        if (device.maxPixelRatio !== next) {
            device.maxPixelRatio = next;
            app.resizeCanvas();
        }
        debugWindow.__namma_pixel_ratio = next;
    };
    apply(ratio);

    const onFrame = () => {
        frames++;
    };
    app.on('framerender', onFrame);

    const timer = window.setInterval(() => {
        const now = performance.now();
        const fps = (frames * 1000) / Math.max(1, now - last);
        frames = 0;
        last = now;
        if (document.hidden) return;
        if (cooldown > 0) {
            cooldown--;
            return;
        }

        if (fps < 45 && ratio > MIN_PIXEL_RATIO) {
            apply(ratio - PIXEL_RATIO_STEP);
            goodSeconds = 0;
            cooldown = 2; // let the frame rate settle before judging again
        } else if (fps >= 58) {
            goodSeconds++;
            if (goodSeconds >= 3 && ratio < cap()) {
                apply(ratio + PIXEL_RATIO_STEP);
                goodSeconds = 0;
                cooldown = 2;
            }
        } else {
            goodSeconds = 0;
        }
    }, 1000);

    const onResize = () => apply(ratio);
    window.addEventListener('resize', onResize);
    return () => {
        window.clearInterval(timer);
        window.removeEventListener('resize', onResize);
        app.off('framerender', onFrame);
    };
}

type SplatBudgetConfiguratorProps = {
    splatBudget?: number;
    splatBudgetMode?: 'limit' | 'target';
};

/**
 * Configures the native PlayCanvas GSplat budget balancer on app.scene.gsplat
 * and exposes live octree/LOD runtime telemetry on window.__namma_lod.
 */
function SplatBudgetConfigurator({ splatBudget = 400000, splatBudgetMode = 'limit' }: SplatBudgetConfiguratorProps) {
    const app = useApp();

    useEffect(() => {
        if (!app?.scene?.gsplat) return;
        return startSplatTelemetry(app, splatBudget, splatBudgetMode);
    }, [app, splatBudget, splatBudgetMode]);

    return null;
}

// Minimal shapes of PlayCanvas internals read for the debug telemetry below.
// These are private engine fields, so every one is optional.
type OctreeInstanceInternals = {
    targetSplats?: number;
    activeSplats?: number;
    nodeLods?: ArrayLike<number>;
    octree?: { files?: { url: string }[]; fileRefCounts?: ArrayLike<number> };
};
type GsplatWorldInternals = {
    _octreeInstances?: Map<unknown, OctreeInstanceInternals>;
    currentVersion?: number;
    getState?: (version?: number) => { totalActiveSplats?: number } | undefined;
};
type GsplatDirectorInternals = {
    camerasMap?: Map<unknown, { layersMap?: Map<unknown, { gsplatManager?: { world?: GsplatWorldInternals } }> }>;
};
type TelemetryAsset = { type: string; loaded: boolean; name: string; file?: { url?: string } };

/** Debug values exposed on window for the inspector and manual checks in the console. */
type NammaDebugWindow = Window & {
    __namma_lod?: Record<string, unknown>;
    __namma_pixel_ratio?: number;
};
const debugWindow = window as NammaDebugWindow;

/** Applies the splat budget and samples LOD telemetry every 500 ms; returns a cleanup function. */
function startSplatTelemetry(
    app: NonNullable<ReturnType<typeof useApp>>,
    splatBudget: number,
    splatBudgetMode: 'limit' | 'target'
): () => void {
    const gsplat = app.scene.gsplat;
    gsplat.splatBudget = splatBudget;
    gsplat.splatBudgetMode = splatBudgetMode;

    let frameCount = 0;
    let lastTime = performance.now();
    let currentFps = 60;

    const intervalId = window.setInterval(() => {
        const now = performance.now();
        const elapsed = (now - lastTime) / 1000;
        if (elapsed > 0) {
            currentFps = Math.round(frameCount / elapsed);
            frameCount = 0;
            lastTime = now;
        }

        const renderer = (app as unknown as { renderer?: { gsplatDirector?: GsplatDirectorInternals } }).renderer;
        const director = renderer?.gsplatDirector;
        let octreeCount = 0;
        let activeSplats = 0;
        let targetSplats = 0;
        let lod0Count = 0;
        let lod1Count = 0;
        let totalNodes = 0;
        const fileRefCounts: Record<string, number> = {};

        director?.camerasMap?.forEach((camData) => {
            camData.layersMap?.forEach((layerData) => {
                const world = layerData.gsplatManager?.world;
                if (!world?._octreeInstances) return;
                octreeCount += world._octreeInstances.size;
                const state = world.getState?.(world.currentVersion);
                if (state?.totalActiveSplats) {
                    activeSplats = Math.max(activeSplats, state.totalActiveSplats);
                }
                world._octreeInstances.forEach((inst) => {
                    if (inst.targetSplats) targetSplats = inst.targetSplats;
                    if (inst.activeSplats) activeSplats = Math.max(activeSplats, inst.activeSplats);
                    if (inst.nodeLods) {
                        for (let i = 0; i < inst.nodeLods.length; i++) {
                            totalNodes++;
                            if (inst.nodeLods[i] === 0) lod0Count++;
                            else if (inst.nodeLods[i] === 1) lod1Count++;
                        }
                    }
                    const refCounts = inst.octree?.fileRefCounts;
                    if (inst.octree?.files && refCounts) {
                        inst.octree.files.forEach((f, idx) => {
                            fileRefCounts[f.url] = refCounts[idx];
                        });
                    }
                });
            });
        });

        const assets = app.assets as unknown as { filter: (fn: (a: TelemetryAsset) => boolean) => TelemetryAsset[] };
        const loadedGsplatAssets = assets
            .filter((a) => a.type === 'gsplat' && a.loaded)
            .map((a) => a.file?.url || a.name);

        debugWindow.__namma_lod = {
            isLodActive: octreeCount > 0,
            octreeCount,
            activeSplats,
            targetSplats,
            splatBudget: gsplat.splatBudget,
            splatBudgetMode: gsplat.splatBudgetMode,
            nodeLodDistribution: { lod0: lod0Count, lod1: lod1Count, total: totalNodes },
            fileRefCounts,
            loadedChunks: loadedGsplatAssets,
            fps: currentFps,
            debugMode: gsplat.debug,
            toggleDebugLod: (enable = true) => {
                gsplat.debug = enable ? 1 : 0;
            }
        };
    }, 500);

    const onFrameRender = () => {
        frameCount++;
    };
    app.on('framerender', onFrameRender);

    return () => {
        window.clearInterval(intervalId);
        app.off('framerender', onFrameRender);
    };
}

type SplatEntityProps = {
    scene: SceneConfig;
    onLoaded: () => void;
    onError: (error: string) => void;
    onProgress: (progress: number | null) => void;
};

function SplatEntity({ scene, onLoaded, onError, onProgress }: SplatEntityProps) {
    const activeAsset = scene.useLod && scene.lodAsset ? scene.lodAsset : scene.asset;
    const { asset, loading, error, subscribe } = useSplat(activeAsset);

    useEffect(() => {
        if (!subscribe) return;
        const unsubscribe = subscribe((meta) => {
            if (typeof meta?.progress === 'number') {
                onProgress(meta.progress);
            }
        });
        return () => {
            if (unsubscribe) unsubscribe();
        };
    }, [subscribe, onProgress]);

    useEffect(() => {
        if (error) {
            onError(typeof error === 'string' ? error : 'Failed to load spatial splat asset');
        } else if (asset && !loading) {
            onLoaded();
        }
    }, [asset, loading, error, onLoaded, onError]);

    if (!asset) return null;

    return (
        <Entity
            name={scene.name}
            position={scene.transform.position}
            rotation={scene.transform.rotation}
            scale={scene.transform.scale}
        >
            <GSplat asset={asset} unified={true} />
        </Entity>
    );
}

export type ViewerCanvasProps = {
    scene: SceneConfig;
    navGrid?: NavGrid | null;
    sceneLabels?: ObjectTags3DDocument | null;
    labelPickMode?: boolean;
    labelPickDistance?: number;
    labelPickClearSignal?: number;
    onLabelPick?: (position: Vec3Tuple) => void;
    highlightedLabelId?: string | null;
    selectedPoiId: string | null;
    selectedOutlineColor: string | null;
    onSelectPoi?: (poi: VenuePoi) => void;
    routeWorldPoints: Vec3Tuple[];
    navigationDebug: boolean;
    calibrationMap: FloorMapTransform | null;
    calibrationBoxHeight: number | null;
    calibrationPoints: CalibrationPoint[];
    poiPickMode: boolean;
    poiPickDistance: number;
    onPoiPick: (position: Vec3Tuple) => void;
    onLoaded: () => void;
    onError: (error: string) => void;
    onProgress: (progress: number | null) => void;
};

type MarkerProjection = { id: string; x: number; y: number };
type RouteProjection = { width: number; height: number; paths: { kind: string; points: MarkerProjection[] }[] };

/** Connect four picked corners around their visible perimeter, regardless of the role labels they were given. */
function orderOutlineCorners(corners: Vec3Tuple[], camera: { worldToScreen: (world: Vec3, screen: Vec3) => Vec3 }): Vec3Tuple[] {
    if (corners.length !== 4) return corners;
    const screen = corners.map((corner): [number, number] => {
        const projected = camera.worldToScreen(new Vec3(...corner), new Vec3());
        return [projected.x, projected.y];
    });
    if (screen.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return corners;
    const candidates = [
        [0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 1, 3],
        [0, 2, 3, 1], [0, 3, 1, 2], [0, 3, 2, 1]
    ];
    let best = candidates[0], bestLength = Infinity;
    for (const order of candidates) {
        const length = order.reduce((sum, index, edge) => {
            const next = order[(edge + 1) % order.length];
            return sum + Math.hypot(screen[index][0] - screen[next][0], screen[index][1] - screen[next][1]);
        }, 0);
        if (length < bestLength) { best = order; bestLength = length; }
    }
    return best.map((index) => corners[index]);
}

function PoiPickProjection({ click, distance, onPick, onProject }: {
    click: { x: number; y: number } | null;
    distance: number;
    onPick: (position: Vec3Tuple) => void;
    onProject: (point: MarkerProjection | null) => void;
}) {
    const app = useApp();
    const [ray, setRay] = useState<{ origin: Vec3Tuple; direction: Vec3Tuple } | null>(null);
    useEffect(() => {
        if (!app || !click) { onProject(null); return; }
        const camera = (app.root.findByName('camera') as unknown as {
            camera?: {
                screenToWorld: (x: number, y: number, depth: number, out?: Vec3) => Vec3;
                entity: { getPosition: () => Vec3 };
            }
        } | null)?.camera;
        if (!camera) return;
        const origin = camera.entity.getPosition();
        const nearPoint = camera.screenToWorld(click.x, click.y, 1, new Vec3());
        const direction = nearPoint.sub(origin).normalize();
        setRay({ origin: [origin.x, origin.y, origin.z], direction: [direction.x, direction.y, direction.z] });
    }, [app, click, onProject]);
    useEffect(() => {
        if (!app || !ray) return;
        const position: Vec3Tuple = ray.origin.map((value, index) => value + distance * ray.direction[index]) as Vec3Tuple;
        onPick(position);
        const world = new Vec3(...position), screen = new Vec3();
        const project = () => {
            const camera = (app.root.findByName('camera') as unknown as { camera?: { worldToScreen: (point: Vec3, out?: Vec3) => Vec3 } } | null)?.camera;
            if (!camera) return;
            camera.worldToScreen(world, screen);
            onProject({ id: 'draft-target', x: screen.x, y: screen.y });
        };
        app.on('update', project);
        project();
        return () => { app.off('update', project); };
    }, [app, ray, distance, onPick, onProject]);
    return null;
}

function CalibrationProjection({ points, onProject }: { points: CalibrationPoint[]; onProject: (markers: MarkerProjection[]) => void }) {
    const app = useApp();
    useEffect(() => {
        if (!app) return;
        const world = new Vec3(), screen = new Vec3();
        const update = () => {
            const camera = (app.root.findByName('camera') as unknown as {
                camera?: {
                    entity: { getPosition: () => Vec3; forward: Vec3 };
                    worldToScreen: (point: Vec3, out: Vec3) => Vec3;
                }
            } | null)?.camera;
            const canvas = app.graphicsDevice.canvas;
            if (!camera || !canvas) return;
            const rect = canvas.getBoundingClientRect();
            const cameraPosition = camera.entity.getPosition(), forward = camera.entity.forward;
            const markers = points.flatMap((point) => {
                if (point.role === 'none' || point.role === 'poi') return [];
                world.set(...point.position);
                if ((world.x - cameraPosition.x) * forward.x + (world.y - cameraPosition.y) * forward.y + (world.z - cameraPosition.z) * forward.z <= 0) return [];
                camera.worldToScreen(world, screen);
                if (!Number.isFinite(screen.x) || !Number.isFinite(screen.y) || screen.x < 0 || screen.y < 0 || screen.x > rect.width || screen.y > rect.height) return [];
                return [{ id: point.id, x: screen.x, y: screen.y }];
            });
            onProject(markers);
        };
        app.on('update', update); update();
        return () => { app.off('update', update); };
    }, [app, points, onProject]);
    return null;
}

function NavigationProjection({ routeWorldPoints, config, debug, boxHeight, fourthCornerOutline, selectedPoiOutline, calibrationBoundaries, onProject }: {
    routeWorldPoints: Vec3Tuple[];
    config?: RouteNavigationConfig;
    debug: boolean;
    boxHeight: number | null;
    fourthCornerOutline: Vec3Tuple[] | null;
    selectedPoiOutline: Vec3Tuple[] | null;
    calibrationBoundaries: { kind: 'walkable' | 'obstacle'; points: Vec3Tuple[] }[];
    onProject: (projection: RouteProjection | null) => void;
}) {
    const app = useApp();
    useEffect(() => {
        if (!app) return;
        const worldPoint = new Vec3(), screenPoint = new Vec3();
        const update = () => {
            const camera = (app.root.findByName('camera') as unknown as {
                camera?: {
                    entity: { getPosition: () => Vec3; forward: Vec3 };
                    worldToScreen: (world: Vec3, screen: Vec3) => Vec3;
                };
            } | null)?.camera;
            const canvas = app.graphicsDevice.canvas;
            if (!camera || !canvas) return;
            const camPos = camera.entity.getPosition();
            const camFwd = camera.entity.forward;
            const depthOf = (p: Vec3Tuple) => (p[0] - camPos.x) * camFwd.x + (p[1] - camPos.y) * camFwd.y + (p[2] - camPos.z) * camFwd.z;
            const clipRoute = (pts: Vec3Tuple[]): Vec3Tuple[][] => {
                const near = 0.15;
                const polylines: Vec3Tuple[][] = [];
                let current: Vec3Tuple[] = [];
                const lerpAtNear = (p1: Vec3Tuple, d1: number, p2: Vec3Tuple, d2: number): Vec3Tuple => {
                    const t = (near - d1) / (d2 - d1);
                    return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t, p1[2] + (p2[2] - p1[2]) * t];
                };
                for (let i = 0; i < pts.length - 1; i++) {
                    const a = pts[i], b = pts[i + 1];
                    const da = depthOf(a), db = depthOf(b);
                    if (da < near && db < near) {
                        if (current.length > 1) polylines.push(current);
                        current = [];
                        continue;
                    }
                    if (da < near) {
                        if (current.length > 1) polylines.push(current);
                        current = [lerpAtNear(a, da, b, db), b];
                    } else if (db < near) {
                        if (!current.length) current.push(a);
                        current.push(lerpAtNear(a, da, b, db));
                        if (current.length > 1) polylines.push(current);
                        current = [];
                    } else {
                        if (!current.length) current.push(a);
                        current.push(b);
                    }
                }
                if (current.length > 1) polylines.push(current);
                return polylines;
            };
            const rect = canvas.getBoundingClientRect();
            const sourcePaths: { kind: string; points: Vec3Tuple[] }[] = routeWorldPoints.length > 1
                ? clipRoute(routeWorldPoints).map((points) => ({ kind: 'route', points })) : [];
            const orderedPoiOutline = selectedPoiOutline?.length === 4 ? orderOutlineCorners(selectedPoiOutline, camera) : null;
            if (orderedPoiOutline) sourcePaths.push({ kind: 'map', points: [...orderedPoiOutline, orderedPoiOutline[0]] });
            if (debug && config?.map) {
                const toWorld = (points: [number, number][]) => points.map((point) => floorMapToWorld(config, point)).filter((point): point is Vec3Tuple => Boolean(point));
                const baseCorners = orderedPoiOutline ?? (fourthCornerOutline ? orderOutlineCorners(fourthCornerOutline, camera) : null) ?? toWorld([[0, 0], [1, 0], [1, 1], [0, 1]]);
                if (!selectedPoiOutline) sourcePaths.push({ kind: 'map', points: [...baseCorners, baseCorners[0]] });
                if (boxHeight && boxHeight > 0) {
                    if (baseCorners.length === 4) {
                        const topCorners = baseCorners.map((point): Vec3Tuple => [point[0], point[1] + boxHeight, point[2]]);
                        sourcePaths.push({ kind: 'box-top', points: [...topCorners, topCorners[0]] });
                        baseCorners.forEach((point, index) => sourcePaths.push({ kind: 'box-side', points: [point, topCorners[index]] }));
                    }
                }
                config.walkableAreas.forEach((area) => sourcePaths.push({ kind: 'walkable', points: toWorld([...area.points, area.points[0]]) }));
                config.obstacles.forEach((obstacle) => sourcePaths.push({ kind: 'obstacle', points: toWorld([...obstacle.points, obstacle.points[0]]) }));
                calibrationBoundaries.forEach((boundary) => sourcePaths.push({
                    kind: boundary.kind,
                    points: boundary.points.length >= 3 ? [...boundary.points, boundary.points[0]] : boundary.points
                }));
            }
            const paths = sourcePaths.flatMap((path) => {
                const points = path.points.map((point) => {
                    worldPoint.set(...point); camera.worldToScreen(worldPoint, screenPoint);
                    return { id: '', x: screenPoint.x, y: screenPoint.y };
                });
                return points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)) ? [{ ...path, points }] : [];
            });
            onProject(paths.length ? { width: rect.width, height: rect.height, paths } : null);
        };
        app.on('update', update); update();
        return () => { app.off('update', update); };
    }, [app, routeWorldPoints, config, debug, boxHeight, fourthCornerOutline, selectedPoiOutline, calibrationBoundaries, onProject]);
    return null;
}

function SceneLabelProjection({ labels, transform, onProject }: {
    labels: ObjectTags3DDocument | null | undefined;
    transform: SceneTransform;
    onProject: (markers: MarkerProjection[]) => void;
}) {
    const app = useApp();
    useEffect(() => {
        if (!app || !labels?.instances?.length) {
            onProject([]);
            return;
        }
        const matrix = new Mat4().setTRS(
            new Vec3(...transform.position),
            new Quat().setFromEulerAngles(...transform.rotation),
            new Vec3(...transform.scale)
        );
        const applyTransform = labels.coordinate_frame !== 'viewer_world';
        const worldPoint = new Vec3();
        const screenPoint = new Vec3();
        let lastSig = '';
        const update = () => {
            const camera = (app.root.findByName('camera') as unknown as {
                camera?: {
                    entity: { getPosition: () => Vec3; forward: Vec3 };
                    worldToScreen: (world: Vec3, screen: Vec3) => Vec3;
                };
            } | null)?.camera;
            const canvas = app.graphicsDevice.canvas;
            if (!camera || !canvas) return;
            const rect = canvas.getBoundingClientRect();
            const camPos = camera.entity.getPosition();
            const forward = camera.entity.forward;
            const next: MarkerProjection[] = [];
            for (const inst of labels.instances) {
                worldPoint.set(...inst.center);
                if (applyTransform) matrix.transformPoint(worldPoint, worldPoint);
                const dx = worldPoint.x - camPos.x;
                const dy = worldPoint.y - camPos.y;
                const dz = worldPoint.z - camPos.z;
                if (dx * forward.x + dy * forward.y + dz * forward.z <= 0) continue;
                camera.worldToScreen(worldPoint, screenPoint);
                if (!Number.isFinite(screenPoint.x) || !Number.isFinite(screenPoint.y)) continue;
                if (screenPoint.x < -40 || screenPoint.y < -40 || screenPoint.x > rect.width + 40 || screenPoint.y > rect.height + 40) continue;
                next.push({ id: inst.id, x: Math.round(screenPoint.x * 2) / 2, y: Math.round(screenPoint.y * 2) / 2 });
            }
            const sig = next.map((m) => `${m.id}:${m.x},${m.y}`).join('|');
            if (sig !== lastSig) {
                lastSig = sig;
                onProject(next);
            }
        };
        app.on('update', update);
        update();
        return () => { app.off('update', update); };
    }, [app, labels, onProject, transform]);
    return null;
}

export const ViewerCanvas: React.FC<ViewerCanvasProps> = ({ scene, navGrid, sceneLabels, labelPickMode = false, labelPickDistance = 2, labelPickClearSignal = 0, onLabelPick, highlightedLabelId = null, selectedPoiId, selectedOutlineColor, routeWorldPoints, navigationDebug, calibrationMap, calibrationBoxHeight, calibrationPoints, poiPickMode, poiPickDistance, onPoiPick, onLoaded, onError, onProgress }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [sceneLabelPositions, setSceneLabelPositions] = useState<MarkerProjection[]>([]);
    const [routeProjection, setRouteProjection] = useState<RouteProjection | null>(null);
    const [pickClick, setPickClick] = useState<{ x: number; y: number } | null>(null);
    const [pickProjection, setPickProjection] = useState<MarkerProjection | null>(null);
    const [labelClick, setLabelClick] = useState<{ signal: number; x: number; y: number } | null>(null);
    const [labelPickProjection, setLabelPickProjection] = useState<MarkerProjection | null>(null);
    const [calibrationMarkers, setCalibrationMarkers] = useState<MarkerProjection[]>([]);
    const activeLabelClick = useMemo(
        () => (labelPickMode && labelClick && labelClick.signal === labelPickClearSignal ? { x: labelClick.x, y: labelClick.y } : null),
        [labelClick, labelPickClearSignal, labelPickMode]
    );
    useEffect(() => {
        if (!poiPickMode) {
            setPickClick(null);
            setPickProjection(null);
        }
    }, [poiPickMode]);
    const visiblePois = useMemo(() => (scene.pois ?? []).filter((poi) => poi.coordinateStatus !== 'placeholder' && poi.viewerPosition), [scene.pois]);
    const selectedPoiOutline = useMemo(() => {
        const poi = visiblePois.find((entry) => entry.id === selectedPoiId && entry.coordinateStatus === 'draft');
        return poi?.draftOutline?.length === 4 ? poi.draftOutline : null;
    }, [visiblePois, selectedPoiId]);
    const fourthCornerOutline = useMemo(() => {
        const corners = (['origin', 'xAxis', 'corner4', 'yAxis'] as const)
            .map((role) => calibrationPoints.find((point) => point.role === role)?.position);
        return corners.every((corner): corner is Vec3Tuple => Boolean(corner)) ? corners as Vec3Tuple[] : null;
    }, [calibrationPoints]);
    const calibrationBoundaries = useMemo(() => {
        const groups = new Map<string, { kind: 'walkable' | 'obstacle'; points: Vec3Tuple[] }>();
        calibrationPoints.filter((point) => point.role === 'walkable' || point.role === 'obstacle').forEach((point) => {
            const key = `${point.role}:${point.name.trim().toLocaleLowerCase()}`;
            const group = groups.get(key) ?? { kind: point.role as 'walkable' | 'obstacle', points: [] };
            group.points.push(point.position);
            groups.set(key, group);
        });
        return [...groups.values()];
    }, [calibrationPoints]);
    const projectionConfig = useMemo(() => calibrationMap ? {
        ...(scene.routeNavigation ?? { enabled: false, map: null, walkableAreas: [], obstacles: [], gridResolution: 72 }),
        map: calibrationMap
    } : scene.routeNavigation, [calibrationMap, scene.routeNavigation]);

    const handleViewerClick = (e: React.MouseEvent) => {
        // Only trigger pointer lock if click was directly on the viewer/canvas
        if (
            (e.target as HTMLElement)?.closest('.ns-hud-header') ||
            (e.target as HTMLElement)?.closest('.ns-info-card') ||
            (e.target as HTMLElement)?.closest('.ns-editor-panel') ||
            (e.target as HTMLElement)?.closest('.ns-poi-panel') ||
            (e.target as HTMLElement)?.closest('.ns-poi-marker') ||
            (e.target as HTMLElement)?.closest('.ns-demo-tag-pin') ||
            (e.target as HTMLElement)?.closest('.ns-corner-label-box') ||
            (e.target as HTMLElement)?.closest('.ns-calibration')
        ) {
            return;
        }
        const canvas = containerRef.current?.querySelector('canvas');
        if (labelPickMode && canvas) {
            const rect = canvas.getBoundingClientRect();
            setLabelClick({ signal: labelPickClearSignal, x: e.clientX - rect.left, y: e.clientY - rect.top });
            return;
        }
        if (poiPickMode && canvas) {
            const rect = canvas.getBoundingClientRect();
            setPickClick({ x: e.clientX - rect.left, y: e.clientY - rect.top });
            return;
        }
        if (canvas && document.pointerLockElement !== canvas) {
            canvas.requestPointerLock();
        }
    };

    const handleConvertedLabelPick = useCallback((worldPosition: Vec3Tuple) => {
        if (!onLabelPick) return;
        const frame = sceneLabels?.coordinate_frame ?? 'colmap_leveled_splat_local';
        if (frame === 'viewer_world') {
            onLabelPick(worldPosition);
            return;
        }
        const inv = new Mat4().setTRS(
            new Vec3(...scene.transform.position),
            new Quat().setFromEulerAngles(...scene.transform.rotation),
            new Vec3(...scene.transform.scale)
        ).invert();
        const local = inv.transformPoint(new Vec3(...worldPosition), new Vec3());
        onLabelPick([local.x, local.y, local.z]);
    }, [onLabelPick, scene.transform, sceneLabels?.coordinate_frame]);

    // Clicking anywhere on the scene is a mouse shortcut only. Keyboard users start
    // mouse-look with the focusable "Click to explore" button rendered by App.tsx.
    return (
        <div ref={containerRef} className={`ns-viewer-container ${poiPickMode || labelPickMode ? 'ns-poi-pick-mode' : ''}`} role="presentation" onClick={handleViewerClick}>
            <Application
                deviceTypes={[DEVICETYPE_WEBGL2, DEVICETYPE_WEBGPU]}
                // Gaussian splats already have analytically smooth alpha edges.
                // MSAA forces WebGPU to render them into a 4x multisampled target,
                // which PlayCanvas reports as several times more expensive.
                graphicsDeviceOptions={{ antialias: false, powerPreference: 'high-performance' }}
                className="ns-playcanvas-canvas"
            >
                {/* Sharp when the GPU has headroom, lighter when it doesn't */}
                <AdaptiveResolution />

                {/* Native GSplat budget and LOD budget mode configuration */}
                <SplatBudgetConfigurator splatBudget={scene.splatBudget} splatBudgetMode={scene.splatBudgetMode} />
                <SceneLabelProjection labels={sceneLabels} transform={scene.transform} onProject={setSceneLabelPositions} />
                <CalibrationProjection points={calibrationPoints} onProject={setCalibrationMarkers} />
                {poiPickMode && <PoiPickProjection click={pickClick} distance={poiPickDistance} onPick={onPoiPick} onProject={setPickProjection} />}
                {labelPickMode && <PoiPickProjection click={activeLabelClick} distance={labelPickDistance} onPick={handleConvertedLabelPick} onProject={setLabelPickProjection} />}
                <NavigationProjection routeWorldPoints={routeWorldPoints} config={projectionConfig} debug={navigationDebug || Boolean(calibrationMap)} boxHeight={calibrationMap ? calibrationBoxHeight : null} fourthCornerOutline={fourthCornerOutline} selectedPoiOutline={selectedPoiOutline} calibrationBoundaries={calibrationBoundaries} onProject={setRouteProjection} />

                {/* Camera positioned at eye level with first-person navigation */}
                <Entity name="camera" position={scene.camera.position}>
                    <Camera
                        clearColor={scene.camera.clearColor || '#0c0d12'}
                        fov={scene.camera.fov}
                        // 10 cm personal-space clip: 3DGS floaters often hover
                        // right on the lens and read as white/dark rings.
                        nearClip={0.1}
                        farClip={1000}
                    />
                    <Script
                        script={FirstPersonControls}
                        navigation={scene.navigation}
                        bounds={scene.bounds}
                        navGrid={navGrid}
                        defaultFloorY={scene.defaultFloorY}
                        initialPosition={scene.camera.position}
                        initialRotation={scene.camera.rotation || [0, 0, 0]}
                        lookAtTarget={scene.camera.lookAt}
                    />
                </Entity>

                {/* 3D Gaussian Splat Entity */}
                <SplatEntity scene={scene} onLoaded={onLoaded} onError={onError} onProgress={onProgress} />
            </Application>
            {routeProjection && (
                <svg className="ns-navigation-overlay" width={routeProjection.width} height={routeProjection.height} aria-label="Venue calibration outlines">
                    {routeProjection.paths.filter((path) => path.kind !== 'route').map((path, index) => <polyline key={`${path.kind}-${index}`} className={`ns-navigation-${path.kind}`}
                        style={path.kind === 'map' && selectedOutlineColor ? { stroke: selectedOutlineColor, strokeWidth: 3,
                            strokeDasharray: '8 4', filter: `drop-shadow(0 1px 2px #000) drop-shadow(0 0 4px ${selectedOutlineColor})` } : undefined}
                        points={path.points.map((point) => `${point.x},${point.y}`).join(' ')} />)}
                </svg>
            )}
            <div className="ns-poi-marker-layer" aria-label="3D object names">
                {sceneLabelPositions.map((marker) => {
                    const inst = sceneLabels?.instances.find((item) => item.id === marker.id);
                    if (!inst) return null;
                    const uncertain = inst.single_view || inst.confidence < 0.5;
                    const isHighlighted = highlightedLabelId === inst.id;
                    return (
                        <div
                            key={`scene-tag-${inst.id}`}
                            className={`ns-demo-tag-pin ${uncertain ? 'uncertain' : ''} ${isHighlighted ? 'highlighted' : ''}`}
                            style={{ left: marker.x, top: marker.y }}
                            title={`${inst.label} (${Math.round(inst.confidence * 100)}%, ${inst.supporting_views} views)`}
                        >
                            <span className="ns-demo-tag-dot" style={{ backgroundColor: colorForLabel(inst.label) }} />
                            <span>{inst.label.replaceAll('_', ' ')}</span>
                        </div>
                    );
                })}
            </div>
            <div className="ns-calibration-marker-layer" aria-label="Draft venue calibration markers">
                {calibrationMarkers.map((marker) => {
                    const point = calibrationPoints.find((item) => item.id === marker.id);
                    if (!point) return null;
                    const label = point.role === 'origin' ? 'Origin (0, 0)' : point.role === 'xAxis' ? 'X end' : point.role === 'yAxis' ? 'Y end' :
                        point.role === 'corner4' ? 'Fourth corner' : point.role === 'walkable' ? `Walkable: ${point.name}` :
                            point.role === 'obstacle' ? `Obstacle: ${point.name}` : `Draft POI: ${point.name}`;
                    return <div key={point.id} className={`ns-calibration-marker ns-calibration-marker-${point.role}`} style={{ left: marker.x, top: marker.y }} title={`${point.name}: ${point.position.join(', ')}`}>
                        <span className="ns-calibration-marker-dot" />
                        <span>{label}</span>
                    </div>;
                })}
            </div>
            {poiPickMode && pickProjection && <div className="ns-poi-pick-preview" style={{ left: pickProjection.x, top: pickProjection.y }} aria-hidden="true">+</div>}
            {activeLabelClick && labelPickProjection && <div className="ns-poi-pick-preview" style={{ left: labelPickProjection.x, top: labelPickProjection.y }} aria-hidden="true">+</div>}
        </div>
    );
};
