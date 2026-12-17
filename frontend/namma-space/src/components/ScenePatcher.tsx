import { useApp } from '@playcanvas/react/hooks';
import { Asset, Entity, Mat4, Quat, Vec3, Vec4 } from 'playcanvas';
import type { CameraComponent } from 'playcanvas';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { sceneOptions, scenesById } from '../config/sceneCatalog';
import { maskModifier, simplifyLasso } from '../patching/patchMask';
import type { Patch, Point2 } from '../patching/patchMask';
import type { SceneConfig } from '../types/scene';
import './scene-patcher.css';

type Mode = 'idle' | 'draw' | 'source';
type Target = Pick<Patch, 'matrix' | 'polygon' | 'near' | 'far' | 'target'> & {
    yaw: number;
    /** The room with the hole, and how to get the camera back to it. */
    sceneId: string;
    unit: number;
    lasso: Point2[];
    view: { position: [number, number, number]; lookAt: [number, number, number] };
};

/** App listens for this and opens the room with the given id. */
export const SELECT_SCENE_EVENT = 'nammaspace:select-scene';
const openRoom = (sceneId: string) => window.dispatchEvent(new CustomEvent(SELECT_SCENE_EVENT, { detail: sceneId }));

/** Switching rooms rebuilds the viewer, so the open hole and the view to return to are kept out here. */
let pending: Target | null = null;
let returnView: { sceneId: string; view: Target['view'] } | null = null;

/** Rooms differ in scale; the eye height says how many units about 1 m is. */
const metre = (scene: SceneConfig) => scene.navigation.eyeHeight / 1.6;

const storageKey = (sceneId: string) => `nammaspace:patches-v1:${sceneId}`;
const percentile = (values: number[], at: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))];

function readPatches(sceneId: string): Patch[] {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(storageKey(sceneId)) || '[]');
        return Array.isArray(saved) ? saved : [];
    } catch { return []; }
}

/** Lasso an area of the splat, cut it out, and fill the hole with another part of the same scene. */
export function ScenePatcher({ scene, asset }: { scene: SceneConfig; asset: Asset }) {
    const app = useApp();
    const [mode, setMode] = useState<Mode>(pending ? 'source' : 'idle');
    const [patches, setPatches] = useState<Patch[]>(() => readPatches(scene.id));
    const [target, setTarget] = useState<Target | null>(pending);
    const [lasso, setLasso] = useState<Point2[]>(pending?.lasso ?? []);
    const [cursor, setCursor] = useState<Point2 | null>(null);
    const [message, setMessage] = useState(() => !pending ? '' : pending.sceneId === scene.id
        ? 'Click the part to copy in, or pick another room.' : `Click the part of ${scene.name} to copy.`);
    const unit = metre(scene);
    const drawing = useRef(false);

    useEffect(() => { localStorage.setItem(storageKey(scene.id), JSON.stringify(patches)); }, [patches, scene.id]);

    // Back from another room: look at the patch again, not at the room's start position
    useEffect(() => {
        if (returnView?.sceneId !== scene.id) return;
        const { view } = returnView;
        const timer = window.setTimeout(() => {
            returnView = null;
            window.dispatchEvent(new CustomEvent('nammaspace:reset', { detail: view }));
        }, 100);
        return () => window.clearTimeout(timer);
    }, [scene.id]);

    // Hide the cut areas in the scene, and add one moved, masked copy of the scene per patch
    useEffect(() => {
        const base = app?.root.findByName(scene.name) as Entity | null;
        if (!app || !base?.gsplat) return;
        const cuts = target?.sceneId === scene.id ? [...patches, target] : patches;
        base.gsplat.setWorkBufferModifier(cuts.length ? maskModifier(null, cuts) : null);
        let removed = false;
        const copies = patches.map((patch, index) => {
            const turn = new Quat().setFromEulerAngles(0, patch.yaw, 0);
            const scale = patch.scale ?? 1;
            const from = patch.from && {
                position: new Vec3(patch.from.transform.position),
                rotation: new Quat().setFromEulerAngles(...patch.from.transform.rotation),
                scale: new Vec3(patch.from.transform.scale)
            };
            const position = turn.transformVector((from?.position ?? base.getPosition()).clone().sub(new Vec3(patch.source)), new Vec3())
                .mulScalar(scale).add(new Vec3(patch.target)).add(new Vec3(patch.offset));
            const copy = new Entity(`patch-${index}`);
            copy.setPosition(position);
            copy.setRotation(new Quat().mul2(turn, from?.rotation ?? base.getRotation()));
            copy.setLocalScale((from?.scale ?? base.getLocalScale()).clone().mulScalar(scale));
            app.root.addChild(copy);
            const show = (splat: Asset) => {
                if (removed) return;
                copy.addComponent('gsplat', { asset: splat, unified: true });
                copy.gsplat!.setWorkBufferModifier(maskModifier(patch, cuts.slice(index + 1)));
            };
            if (patch.from) {
                const url = patch.from.asset;
                let other = app.assets.find(url, 'gsplat');
                if (!other) {
                    other = new Asset(url, 'gsplat', { url });
                    other.once('error', () => setMessage('The room this patch came from could not be loaded.'));
                    app.assets.add(other);
                }
                other.ready(show);
                app.assets.load(other);
            } else show(asset);
            return copy;
        });
        return () => { removed = true; copies.forEach((copy) => copy.destroy()); };
    }, [app, asset, patches, scene.name, scene.transform, target]);

    const getCamera = () => (app?.root.findByName('camera') as Entity | null)?.camera as CameraComponent | undefined;

    /** Depths of the splats whose centre `accept` takes, given their place on screen (-1..1). */
    const scan = (matrix: Mat4, accept: (x: number, y: number, depth: number) => void) => {
        const base = app?.root.findByName(scene.name) as Entity | null;
        const centers = (asset.resource as unknown as { centers: Float32Array | null })?.centers;
        if (!base || !centers?.length) return false;
        const m = new Mat4().mul2(matrix, base.getWorldTransform()).data;
        for (let i = 0; i < centers.length; i += 3) {
            const x = centers[i], y = centers[i + 1], z = centers[i + 2];
            const w = m[3] * x + m[7] * y + m[11] * z + m[15];
            if (w > 0.15 * unit) accept((m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, w);
        }
        return true;
    };

    const viewNow = () => {
        const camera = getCamera();
        if (!camera) return null;
        const forward = camera.entity.forward;
        return {
            matrix: new Mat4().mul2(camera.projectionMatrix, camera.viewMatrix),
            yaw: Math.atan2(-forward.x, -forward.z) * 180 / Math.PI
        };
    };

    const worldAt = (matrix: Mat4, x: number, y: number, depth: number): [number, number, number] => {
        const camera = getCamera()!;
        const far = new Mat4().copy(matrix).invert().transformVec4(new Vec4(x, y, 0.5, 1));
        const eye = camera.entity.getPosition(), forward = camera.entity.forward;
        const ray = new Vec3(far.x / far.w, far.y / far.w, far.z / far.w).sub(eye);
        ray.mulScalar(depth / ray.dot(forward)).add(eye);
        return [ray.x, ray.y, ray.z];
    };

    const toNdc = (point: Point2): Point2 => {
        const rect = app!.graphicsDevice.canvas.getBoundingClientRect();
        return [(point[0] - rect.left) / rect.width * 2 - 1, 1 - (point[1] - rect.top) / rect.height * 2];
    };

    const finishLasso = () => {
        drawing.current = false;
        const view = viewNow();
        const polygon = simplifyLasso(lasso).map(toNdc);
        if (!view || polygon.length < 3) { setLasso([]); return; }
        const xs = polygon.map((p) => p[0]), ys = polygon.map((p) => p[1]);
        const left = Math.min(...xs), bottom = Math.min(...ys);
        const width = Math.max(...xs) - left, height = Math.max(...ys) - bottom;
        const inside = (x: number, y: number) => polygon.reduce((hit, [ax, ay], i) => {
            const [bx, by] = polygon[(i + 1) % polygon.length];
            return (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !hit : hit;
        }, false);
        // Nearest surface per cell, so the cut stops at what is visible instead of going through the building
        const cells = new Map<number, number[]>();
        scan(view.matrix, (x, y, depth) => {
            if (x < left || y < bottom || x > left + width || y > bottom + height || !inside(x, y)) return;
            const key = Math.floor((x - left) / width * 10) * 100 + Math.floor((y - bottom) / height * 10);
            const cell = cells.get(key);
            if (cell) cell.push(depth); else cells.set(key, [depth]);
        });
        const fronts = [...cells.values()].map((depths) => percentile(depths, 0.1));
        if (!fronts.length) { setLasso([]); setMessage('Nothing there. Draw around a visible area.'); return; }
        const near = percentile(fronts, 0.05), middle = percentile(fronts, 0.5), far = percentile(fronts, 0.85) + 0.25 * unit;
        const camera = getCamera()!.entity, eye = camera.getPosition();
        const ahead = eye.clone().add(camera.forward);
        pending = {
            sceneId: scene.id, unit, lasso,
            view: { position: [eye.x, eye.y, eye.z], lookAt: [ahead.x, ahead.y, ahead.z] },
            matrix: [...view.matrix.data], polygon, near: Math.max(0.05, near - 0.6 * unit), far, yaw: view.yaw,
            target: worldAt(view.matrix, left + width / 2, bottom + height / 2, middle)
        };
        setTarget(pending);
        setMode('source');
        setMessage('Click the part to copy in, or pick another room.');
    };

    const pickSource = (point: Point2) => {
        const view = viewNow();
        if (!view || !target) return;
        const [cx, cy] = toNdc(point);
        const depths: number[] = [];
        scan(view.matrix, (x, y, depth) => { if (Math.hypot(x - cx, y - cy) < 0.04) depths.push(depth); });
        if (!depths.length) { setMessage('Nothing there. Click a visible surface.'); return; }
        const source = worldAt(view.matrix, cx, cy, percentile(depths, 0.1));
        const { matrix, polygon, near, far, sceneId } = target;
        const patch: Patch = { matrix, polygon, near, far, target: target.target, source, yaw: target.yaw - view.yaw, offset: [0, 0, 0], slack: 0.6 * target.unit };
        pending = null;
        if (sceneId !== scene.id) {
            // Copied from another room: what was clicked lands in the middle of the hole, at real-life size
            const copied: Patch = { ...patch, scale: target.unit / unit, slack: target.unit, from: { asset: scene.asset, transform: scene.transform } };
            localStorage.setItem(storageKey(sceneId), JSON.stringify([...readPatches(sceneId), copied]));
            returnView = { sceneId, view: target.view };
            openRoom(sceneId);
            return;
        }
        source[1] = target.target[1]; // same height, so floors stay on the floor and walls line up
        setPatches((current) => [...current, patch]);
        setTarget(null); setLasso([]); setMode('idle');
        setMessage('Patched. Use the arrows to fine-tune it.');
    };
    const pickRef = useRef(pickSource);
    useEffect(() => { pickRef.current = pickSource; });

    // While choosing the source, a drag still looks around and only a clean click picks
    useEffect(() => {
        if (mode !== 'source' || !app) return;
        const canvas = app.graphicsDevice.canvas;
        let down: Point2 = [0, 0];
        const onDown = (event: MouseEvent) => { down = [event.clientX, event.clientY]; };
        const onMove = (event: MouseEvent) => setCursor([event.clientX, event.clientY]);
        const onClick = (event: MouseEvent) => {
            if (event.target !== canvas) return;
            event.stopPropagation();
            if (Math.hypot(event.clientX - down[0], event.clientY - down[1]) < 6) pickRef.current([event.clientX, event.clientY]);
        };
        window.addEventListener('mousedown', onDown, true);
        window.addEventListener('mousemove', onMove, true);
        window.addEventListener('click', onClick, true);
        return () => {
            window.removeEventListener('mousedown', onDown, true);
            window.removeEventListener('mousemove', onMove, true);
            window.removeEventListener('click', onClick, true);
            setCursor(null);
        };
    }, [app, mode]);

    useEffect(() => {
        document.body.classList.toggle('ns-patching', mode !== 'idle');
        return () => document.body.classList.remove('ns-patching');
    }, [mode]);

    const cancel = () => {
        const home = pending;
        pending = null;
        if (home && home.sceneId !== scene.id) {
            returnView = { sceneId: home.sceneId, view: home.view };
            openRoom(home.sceneId);
            return;
        }
        drawing.current = false; setMode('idle'); setTarget(null); setLasso([]); setMessage('');
    };
    const start = () => {
        if (document.pointerLockElement) document.exitPointerLock();
        setLasso([]); setMode('draw'); setMessage('Draw freely around the area to replace.');
    };
    const adjust = (right: number, up: number, forward: number, yaw = 0, size = 1) => {
        const camera = getCamera();
        if (!camera) return;
        const r = camera.entity.right, f = camera.entity.forward;
        const flat = Math.hypot(f.x, f.z) || 1;
        setPatches((current) => current.map((patch, i) => i < current.length - 1 ? patch : {
            ...patch, yaw: patch.yaw + yaw, scale: (patch.scale ?? 1) * size,
            offset: [patch.offset[0] + (r.x * right + f.x / flat * forward) * unit, patch.offset[1] + up * unit, patch.offset[2] + (r.z * right + f.z / flat * forward) * unit]
        }));
    };

    const middle = lasso.length ? [
        (Math.min(...lasso.map((p) => p[0])) + Math.max(...lasso.map((p) => p[0]))) / 2,
        (Math.min(...lasso.map((p) => p[1])) + Math.max(...lasso.map((p) => p[1]))) / 2
    ] : [0, 0];
    const outline = lasso.map(([x, y]) => `${x},${y}`).join(' ');
    const stop = (event: React.SyntheticEvent) => event.stopPropagation();

    return createPortal(
        <div role="presentation" onClick={stop} onMouseDown={stop}>
            {mode === 'draw' && <svg className="ns-patch-canvas"
                onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drawing.current = true;
                    setLasso([[event.clientX, event.clientY]]);
                }}
                onPointerMove={(event) => { if (drawing.current) setLasso((points) => [...points, [event.clientX, event.clientY]]); }}
                onPointerUp={finishLasso}>
                <polygon points={outline} />
            </svg>}
            {mode === 'source' && cursor && <svg className="ns-patch-canvas is-ghost">
                <polygon points={outline} transform={`translate(${cursor[0] - middle[0]} ${cursor[1] - middle[1]})`} />
            </svg>}
            <div className="ns-patch-panel" role="group" aria-label="Patch area">
                {message && <span role="status">{message}</span>}
                <div>
                    {mode === 'idle'
                        ? <button type="button" className="is-primary" onClick={start}>Patch area</button>
                        : <button type="button" onClick={cancel}>Cancel</button>}
                    {mode === 'source' && <label>Copy from <select value={scene.id} onChange={(event) => openRoom(event.target.value)}>
                        {sceneOptions.filter(({ id }) => scenesById[id]).map(({ id, name }) => <option key={id} value={id}>{id === target?.sceneId ? `${name} (this patch)` : name}</option>)}
                    </select></label>}
                    {mode === 'idle' && patches.length > 0 && <>
                        <button type="button" onClick={() => setPatches((current) => current.slice(0, -1))}>Undo</button>
                        <button type="button" onClick={() => { setPatches([]); setMessage(''); }}>Clear all</button>
                    </>}
                </div>
                {mode === 'idle' && patches.length > 0 && <div>
                    <button type="button" aria-label="Move patch left" onClick={() => adjust(-0.1, 0, 0)}>←</button>
                    <button type="button" aria-label="Move patch right" onClick={() => adjust(0.1, 0, 0)}>→</button>
                    <button type="button" aria-label="Move patch up" onClick={() => adjust(0, 0.1, 0)}>↑</button>
                    <button type="button" aria-label="Move patch down" onClick={() => adjust(0, -0.1, 0)}>↓</button>
                    <button type="button" onClick={() => adjust(0, 0, -0.1)}>Nearer</button>
                    <button type="button" onClick={() => adjust(0, 0, 0.1)}>Farther</button>
                    <button type="button" onClick={() => adjust(0, 0, 0, 15)}>Rotate</button>
                    <button type="button" onClick={() => adjust(0, 0, 0, 0, 1.15)}>Bigger</button>
                    <button type="button" onClick={() => adjust(0, 0, 0, 0, 1 / 1.15)}>Smaller</button>
                </div>}
            </div>
        </div>, document.body);
}
