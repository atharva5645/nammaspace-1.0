import { Application, Entity } from '@playcanvas/react';
import { Camera, Light, Script } from '@playcanvas/react/components';
import { useApp } from '@playcanvas/react/hooks';
import {
    Color,
    DEVICETYPE_WEBGL2,
    DEVICETYPE_WEBGPU,
    Entity as PcEntity,
    Mesh,
    MeshInstance,
    PRIMITIVE_LINES,
    PRIMITIVE_POINTS,
    StandardMaterial,
    Vec3
} from 'playcanvas';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { PreviewOrbitControls } from '../controls/PreviewOrbitControls';
import type { ObjectTag3DInstance, ObjectTags3DDocument } from '../services/intakeApi';

import { colorForLabel } from './tagColors';
import './surface-preview.css';

type SceneNorm = { center: [number, number, number]; scale: number };
type PlyData = { positions: Float32Array; normals: Float32Array | null; colors: Uint8Array | null; indices: Uint32Array; norm: SceneNorm };
type SparseData = { positions: Float32Array; colors: Uint8Array; norm: SceneNorm };
type ProjectedTag = { id: string; x: number; y: number };

const scalarTypes: Record<string, { bytes: number; read: (view: DataView, offset: number) => number }> = {
    char: { bytes: 1, read: (v, o) => v.getInt8(o) }, int8: { bytes: 1, read: (v, o) => v.getInt8(o) },
    uchar: { bytes: 1, read: (v, o) => v.getUint8(o) }, uint8: { bytes: 1, read: (v, o) => v.getUint8(o) },
    short: { bytes: 2, read: (v, o) => v.getInt16(o, true) }, int16: { bytes: 2, read: (v, o) => v.getInt16(o, true) },
    ushort: { bytes: 2, read: (v, o) => v.getUint16(o, true) }, uint16: { bytes: 2, read: (v, o) => v.getUint16(o, true) },
    int: { bytes: 4, read: (v, o) => v.getInt32(o, true) }, int32: { bytes: 4, read: (v, o) => v.getInt32(o, true) },
    uint: { bytes: 4, read: (v, o) => v.getUint32(o, true) }, uint32: { bytes: 4, read: (v, o) => v.getUint32(o, true) },
    float: { bytes: 4, read: (v, o) => v.getFloat32(o, true) }, float32: { bytes: 4, read: (v, o) => v.getFloat32(o, true) },
    double: { bytes: 8, read: (v, o) => v.getFloat64(o, true) }, float64: { bytes: 8, read: (v, o) => v.getFloat64(o, true) }
};

function normalizePositions(vertices: Float32Array): SceneNorm {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < vertices.length; i += 3) {
        minX = Math.min(minX, vertices[i]);
        minY = Math.min(minY, vertices[i + 1]);
        minZ = Math.min(minZ, vertices[i + 2]);
        maxX = Math.max(maxX, vertices[i]);
        maxY = Math.max(maxY, vertices[i + 1]);
        maxZ = Math.max(maxZ, vertices[i + 2]);
    }
    if (!Number.isFinite(minX)) {
        return { center: [0, 0, 0], scale: 1 };
    }
    const scale = 4 / Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.001);
    const center: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    for (let i = 0; i < vertices.length; i += 3) {
        vertices[i] = (vertices[i] - center[0]) * scale;
        vertices[i + 1] = (vertices[i + 1] - center[1]) * scale;
        vertices[i + 2] = (vertices[i + 2] - center[2]) * scale;
    }
    return { center, scale };
}

function normFromInstances(instances: ObjectTag3DInstance[]): SceneNorm {
    if (!instances.length) return { center: [0, 0, 0], scale: 1 };
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const inst of instances) {
        minX = Math.min(minX, inst.box_min[0]);
        minY = Math.min(minY, inst.box_min[1]);
        minZ = Math.min(minZ, inst.box_min[2]);
        maxX = Math.max(maxX, inst.box_max[0]);
        maxY = Math.max(maxY, inst.box_max[1]);
        maxZ = Math.max(maxZ, inst.box_max[2]);
    }
    const scale = 4 / Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.001);
    return { center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2], scale };
}

async function parsePly(url: string): Promise<PlyData> {
    const buffer = await (await fetch(url)).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const headerEnd = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 128 * 1024))).match(/end_header\r?\n/);
    if (!headerEnd || headerEnd.index === undefined) throw new Error('The surface file has an invalid PLY header.');
    const headerBytes = new TextEncoder().encode(headerEnd[0]).length;
    const dataOffset = headerEnd.index + headerBytes;
    const header = new TextDecoder().decode(bytes.subarray(0, dataOffset)).replace(/\r/g, '');
    const format = header.match(/^format (\S+)/m)?.[1];
    const vertexCount = Number(header.match(/^element vertex (\d+)/m)?.[1] || 0);
    const faceCount = Number(header.match(/^element face (\d+)/m)?.[1] || 0);
    const vertexSection = header.match(/^element vertex \d+\n([\s\S]*?)(?=^element |^end_header)/m)?.[1] || '';
    const properties = [...vertexSection.matchAll(/^property (\S+) (\S+)$/gm)].map((match) => ({ type: match[1], name: match[2] }));
    if (!vertexCount || !faceCount || !properties.some((property) => property.name === 'x') || !properties.some((property) => property.name === 'y') || !properties.some((property) => property.name === 'z')) {
        throw new Error('The PLY file does not contain a triangle surface.');
    }
    const vertices = new Float32Array(vertexCount * 3);
    const normals = ['nx', 'ny', 'nz'].every((name) => properties.some((property) => property.name === name)) ? new Float32Array(vertexCount * 3) : null;
    const hasColors = ['red', 'green', 'blue'].every((name) => properties.some((property) => property.name === name));
    const colors = hasColors ? new Uint8Array(vertexCount * 3) : null;
    const faces: number[] = [];
    if (format === 'ascii') {
        const lines = new TextDecoder().decode(bytes.subarray(dataOffset)).trim().split(/\r?\n/);
        for (let i = 0; i < vertexCount; i++) {
            const values = lines[i].trim().split(/\s+/).map(Number);
            properties.forEach((property, p) => {
                const axis = property.name === 'x' ? 0 : property.name === 'y' ? 1 : property.name === 'z' ? 2 : -1;
                if (axis >= 0) vertices[i * 3 + axis] = values[p];
                if (normals && ['nx', 'ny', 'nz'].includes(property.name)) normals[i * 3 + ['nx', 'ny', 'nz'].indexOf(property.name)] = values[p];
                if (colors && ['red', 'green', 'blue'].includes(property.name)) colors[i * 3 + ['red', 'green', 'blue'].indexOf(property.name)] = values[p];
            });
        }
        for (let i = vertexCount; i < vertexCount + faceCount; i++) {
            const values = lines[i].trim().split(/\s+/).map(Number);
            const list = values.slice(1, 1 + values[0]);
            for (let p = 1; p + 1 < list.length; p++) faces.push(list[0], list[p], list[p + 1]);
        }
    } else if (format === 'binary_little_endian') {
        const view = new DataView(buffer);
        let offset = dataOffset;
        for (let i = 0; i < vertexCount; i++) {
            for (const property of properties) {
                const scalar = scalarTypes[property.type];
                if (!scalar) throw new Error(`Unsupported PLY value type: ${property.type}`);
                const value = scalar.read(view, offset);
                offset += scalar.bytes;
                const axis = ['x', 'y', 'z'].indexOf(property.name);
                const normalAxis = ['nx', 'ny', 'nz'].indexOf(property.name);
                const colorAxis = ['red', 'green', 'blue'].indexOf(property.name);
                if (axis >= 0) vertices[i * 3 + axis] = value;
                if (normals && normalAxis >= 0) normals[i * 3 + normalAxis] = value;
                if (colors && colorAxis >= 0) colors[i * 3 + colorAxis] = value;
            }
        }
        const faceSection = header.split(/^element face \d+\s*$/m)[1]?.split(/^element |^end_header/m)[0] || '';
        const listProperty = faceSection.match(/^property list (\S+) (\S+) (\S+)$/m);
        if (!listProperty) throw new Error('The PLY surface does not have indexed triangle faces.');
        const countType = scalarTypes[listProperty[1]];
        const indexType = scalarTypes[listProperty[2]];
        if (!countType || !indexType) throw new Error('The PLY face index type is not supported.');
        for (let i = 0; i < faceCount; i++) {
            const count = countType.read(view, offset);
            offset += countType.bytes;
            const polygon: number[] = [];
            for (let j = 0; j < count; j++) {
                polygon.push(indexType.read(view, offset));
                offset += indexType.bytes;
            }
            for (let j = 1; j + 1 < polygon.length; j++) faces.push(polygon[0], polygon[j], polygon[j + 1]);
        }
    } else {
        throw new Error('The surface encoding is not supported by this viewer.');
    }
    if (!faces.length) throw new Error('The surface file contains no renderable triangles.');
    const norm = normalizePositions(vertices);
    return { positions: vertices, normals, colors, indices: Uint32Array.from(faces), norm };
}

async function parseSparsePointsTxt(url: string): Promise<SparseData> {
    const text = await (await fetch(url)).text();
    const coords: number[] = [];
    const cols: number[] = [];
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const parts = line.split(/\s+/);
        if (parts.length < 7) continue;
        const x = Number(parts[1]);
        const y = Number(parts[2]);
        const z = Number(parts[3]);
        const r = Number(parts[4]);
        const g = Number(parts[5]);
        const b = Number(parts[6]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        coords.push(x, y, z);
        cols.push(
            Math.max(0, Math.min(255, Math.round(r))),
            Math.max(0, Math.min(255, Math.round(g))),
            Math.max(0, Math.min(255, Math.round(b)))
        );
    }
    if (!coords.length) throw new Error('The sparse point cloud contains no valid 3D points.');
    const positions = new Float32Array(coords);
    const colors = new Uint8Array(cols);
    const norm = normalizePositions(positions);
    return { positions, colors, norm };
}

function SurfaceMesh({ src, onNorm, onError }: { src: string; onNorm: (norm: SceneNorm) => void; onError: (message: string) => void }) {
    const app = useApp();
    const entityRef = useRef<PcEntity | null>(null);
    useEffect(() => {
        if (!app?.graphicsDevice) return;
        let cancelled = false;
        let mesh: Mesh | null = null;
        let material: StandardMaterial | null = null;
        void parsePly(src).then((data) => {
            if (cancelled) return;
            onNorm(data.norm);
            mesh = new Mesh(app.graphicsDevice);
            mesh.setPositions(data.positions);
            if (data.normals) mesh.setNormals(data.normals);
            if (data.colors) mesh.setColors(data.colors, 3);
            mesh.setIndices(data.indices);
            mesh.update();
            material = new StandardMaterial();
            material.diffuse = new Color(1, 1, 1);
            material.diffuseVertexColor = Boolean(data.colors);
            material.useLighting = true;
            material.update();
            const instance = new MeshInstance(mesh, material);
            const entity = new PcEntity('reconstructed-room-surface');
            entity.addComponent('render', { meshInstances: [instance] });
            app.scene.root.addChild(entity);
            entityRef.current = entity;
        }).catch((error: unknown) => {
            if (!cancelled) onError(error instanceof Error ? error.message : 'Could not load this surface mesh.');
        });
        return () => {
            cancelled = true;
            entityRef.current?.destroy();
            entityRef.current = null;
            mesh?.destroy();
            material?.destroy();
        };
    }, [app, src, onNorm, onError]);
    return null;
}

function SparsePointCloud({ src, onNorm, onError }: { src: string; onNorm: (norm: SceneNorm) => void; onError: (message: string) => void }) {
    const app = useApp();
    const entityRef = useRef<PcEntity | null>(null);
    useEffect(() => {
        if (!app?.graphicsDevice) return;
        let cancelled = false;
        let mesh: Mesh | null = null;
        let material: StandardMaterial | null = null;
        void parseSparsePointsTxt(src).then((data) => {
            if (cancelled) return;
            onNorm(data.norm);
            mesh = new Mesh(app.graphicsDevice);
            mesh.setPositions(data.positions);
            mesh.setColors(data.colors, 3);
            mesh.update(PRIMITIVE_POINTS);
            material = new StandardMaterial();
            material.diffuse = new Color(0, 0, 0);
            material.emissive = new Color(1, 1, 1);
            material.emissiveVertexColor = true;
            material.useLighting = false;
            material.update();
            const instance = new MeshInstance(mesh, material);
            const entity = new PcEntity('reconstructed-sparse-points');
            entity.addComponent('render', { meshInstances: [instance] });
            app.scene.root.addChild(entity);
            entityRef.current = entity;
        }).catch((error: unknown) => {
            if (!cancelled) onError(error instanceof Error ? error.message : 'Could not load sparse 3D points.');
        });
        return () => {
            cancelled = true;
            entityRef.current?.destroy();
            entityRef.current = null;
            mesh?.destroy();
            material?.destroy();
        };
    }, [app, src, onNorm, onError]);
    return null;
}

function hexToColor(hex: string): Color {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return new Color(r, g, b);
}

function TagBoxes3D({ instances, norm, selectedId }: { instances: ObjectTag3DInstance[]; norm: SceneNorm; selectedId: string | null }) {
    const app = useApp();
    useEffect(() => {
        if (!app?.graphicsDevice || !instances.length) return;
        const createdMeshes: Mesh[] = [];
        const createdMats: StandardMaterial[] = [];
        const createdEntities: PcEntity[] = [];

        for (const inst of instances) {
            const x0 = (inst.box_min[0] - norm.center[0]) * norm.scale;
            const y0 = (inst.box_min[1] - norm.center[1]) * norm.scale;
            const z0 = (inst.box_min[2] - norm.center[2]) * norm.scale;
            const x1 = (inst.box_max[0] - norm.center[0]) * norm.scale;
            const y1 = (inst.box_max[1] - norm.center[1]) * norm.scale;
            const z1 = (inst.box_max[2] - norm.center[2]) * norm.scale;

            const lineVerts = new Float32Array([
                // bottom
                x0, y0, z0, x1, y0, z0,
                x1, y0, z0, x1, y0, z1,
                x1, y0, z1, x0, y0, z1,
                x0, y0, z1, x0, y0, z0,
                // top
                x0, y1, z0, x1, y1, z0,
                x1, y1, z0, x1, y1, z1,
                x1, y1, z1, x0, y1, z1,
                x0, y1, z1, x0, y1, z0,
                // verticals
                x0, y0, z0, x0, y1, z0,
                x1, y0, z0, x1, y1, z0,
                x1, y0, z1, x1, y1, z1,
                x0, y0, z1, x0, y1, z1
            ]);
            const mesh = new Mesh(app.graphicsDevice);
            mesh.setPositions(lineVerts);
            mesh.update(PRIMITIVE_LINES);
            const mat = new StandardMaterial();
            const color = inst.id === selectedId ? new Color(1, 0.78, 0.16) : hexToColor(colorForLabel(inst.label));
            mat.diffuse = new Color(0, 0, 0);
            mat.emissive = color;
            mat.useLighting = false;
            mat.update();
            const entity = new PcEntity(`tag-box-${inst.id}`);
            entity.addComponent('render', { meshInstances: [new MeshInstance(mesh, mat)] });
            app.scene.root.addChild(entity);
            createdMeshes.push(mesh);
            createdMats.push(mat);
            createdEntities.push(entity);
        }

        return () => {
            createdEntities.forEach((e) => e.destroy());
            createdMeshes.forEach((m) => m.destroy());
            createdMats.forEach((m) => m.destroy());
        };
    }, [app, instances, norm, selectedId]);
    return null;
}

function TagProjection3D({ instances, norm, onProject }: {
    instances: ObjectTag3DInstance[];
    norm: SceneNorm;
    onProject: (projected: ProjectedTag[]) => void;
}) {
    const app = useApp();
    useEffect(() => {
        if (!app) return;
        const worldPoint = new Vec3();
        const screenPoint = new Vec3();
        let lastSignature = '';
        const update = () => {
            const camera = (app.root.findByName('surface-preview-camera') as unknown as {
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
            const next: ProjectedTag[] = [];
            for (const inst of instances) {
                const wx = (inst.center[0] - norm.center[0]) * norm.scale;
                const wy = (inst.center[1] - norm.center[1]) * norm.scale;
                const wz = (inst.center[2] - norm.center[2]) * norm.scale;
                worldPoint.set(wx, wy, wz);
                const dx = wx - camPos.x;
                const dy = wy - camPos.y;
                const dz = wz - camPos.z;
                if (dx * forward.x + dy * forward.y + dz * forward.z <= 0) continue;
                camera.worldToScreen(worldPoint, screenPoint);
                if (!Number.isFinite(screenPoint.x) || !Number.isFinite(screenPoint.y)) continue;
                if (screenPoint.x < -40 || screenPoint.y < -40 || screenPoint.x > rect.width + 40 || screenPoint.y > rect.height + 40) continue;
                next.push({ id: inst.id, x: Math.round(screenPoint.x * 2) / 2, y: Math.round(screenPoint.y * 2) / 2 });
            }
            const sig = next.map((p) => `${p.id}:${p.x},${p.y}`).join('|');
            if (sig !== lastSignature) {
                lastSignature = sig;
                onProject(next);
            }
        };
        app.on('update', update);
        update();
        return () => {
            app.off('update', update);
        };
    }, [app, instances, norm, onProject]);
    return null;
}

export function SurfacePreview3D({ src, sparseSrc, tags3d, onReview2D }: {
    src?: string;
    sparseSrc?: string;
    tags3d?: ObjectTags3DDocument | null;
    onReview2D?: () => void;
}) {
    const [error, setError] = useState('');
    const [geometryNorm, setGeometryNorm] = useState<SceneNorm | null>(null);
    const [showTags, setShowTags] = useState(true);
    const [showBoxes, setShowBoxes] = useState(false);
    const [minConfidence, setMinConfidence] = useState(0);
    const [hiddenLabels, setHiddenLabels] = useState<Record<string, boolean>>({});
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [projected, setProjected] = useState<ProjectedTag[]>([]);

    const handleNorm = useCallback((norm: SceneNorm) => setGeometryNorm(norm), []);
    const handleProject = useCallback((points: ProjectedTag[]) => setProjected(points), []);

    const instances = useMemo(() => tags3d?.instances ?? [], [tags3d]);
    const activeNorm = useMemo(
        () => geometryNorm ?? normFromInstances(instances),
        [geometryNorm, instances]
    );
    const labels = useMemo(
        () => [...new Set(instances.map((inst) => inst.label))].sort(),
        [instances]
    );
    const visibleInstances = useMemo(
        () => (showTags ? instances.filter((inst) => inst.confidence >= minConfidence && !hiddenLabels[inst.label]) : []),
        [hiddenLabels, instances, minConfidence, showTags]
    );
    const visibleById = useMemo(
        () => new Map(visibleInstances.map((inst) => [inst.id, inst])),
        [visibleInstances]
    );
    const selectedInstance = useMemo(
        () => instances.find((inst) => inst.id === selectedId) ?? null,
        [instances, selectedId]
    );
    const hasTagControls = instances.length > 0;

    return (
        <div className={`ns-surface-3d-shell ${hasTagControls ? 'has-controls' : ''}`}>
            {hasTagControls && (
                <>
                    <div className="ns-surface-controls">
                        <label className="ns-surface-toggle">
                            <input type="checkbox" checked={showTags} onChange={(e) => setShowTags(e.target.checked)} />
                            Show tags ({visibleInstances.length}/{instances.length})
                        </label>
                        <label className="ns-surface-toggle">
                            <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} disabled={!showTags} />
                            3D boxes
                        </label>
                        <label className="ns-surface-slider">
                            Min confidence {Math.round(minConfidence * 100)}%
                            <input
                                type="range"
                                min={0}
                                max={0.9}
                                step={0.05}
                                value={minConfidence}
                                onChange={(e) => setMinConfidence(Number(e.target.value))}
                            />
                        </label>
                    </div>
                    {labels.length > 0 && (
                        <div className="ns-surface-filter-row" aria-label="Filter 3D labels">
                            {labels.map((label) => {
                                const hidden = Boolean(hiddenLabels[label]);
                                return (
                                    <button
                                        key={label}
                                        type="button"
                                        className={`ns-tags-filter-pill ${hidden ? 'hidden' : ''}`}
                                        onClick={() => setHiddenLabels((prev) => ({ ...prev, [label]: !prev[label] }))}
                                    >
                                        <span className="ns-tags-swatch" style={{ backgroundColor: colorForLabel(label) }} />
                                        {label.replaceAll('_', ' ')}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </>
            )}

            <div className="ns-surface-preview" aria-label="Interactive reconstructed 3D preview">
                <Application deviceTypes={[DEVICETYPE_WEBGPU, DEVICETYPE_WEBGL2]} graphicsDeviceOptions={{ antialias: true, powerPreference: 'high-performance' }}>
                    <Entity name="surface-preview-camera" position={[5, 3.7, 5]}>
                        <Camera clearColor="#f4f0eb" fov={38} nearClip={0.01} farClip={1000} />
                        <Script script={PreviewOrbitControls} pivot={[0, 0, 0]} />
                    </Entity>
                    <Entity name="surface-preview-key" rotation={[35, 25, 0]}><Light type="directional" /></Entity>
                    <Entity name="surface-preview-fill" rotation={[20, -140, 0]}><Light type="directional" /></Entity>
                    {src && <SurfaceMesh src={src} onNorm={handleNorm} onError={setError} />}
                    {!src && sparseSrc && <SparsePointCloud src={sparseSrc} onNorm={handleNorm} onError={setError} />}
                    {showTags && showBoxes && <TagBoxes3D instances={visibleInstances} norm={activeNorm} selectedId={selectedId} />}
                    {showTags && visibleInstances.length > 0 && <TagProjection3D instances={visibleInstances} norm={activeNorm} onProject={handleProject} />}
                </Application>

                {showTags && projected.length > 0 && (
                    <div className="ns-surface-label-layer" aria-label="3D object tag labels">
                        {projected.map((pos) => {
                            const inst = visibleById.get(pos.id);
                            if (!inst) return null;
                            const uncertain = inst.single_view || inst.confidence < 0.5;
                            const isSelected = inst.id === selectedId;
                            return (
                                <button
                                    key={inst.id}
                                    type="button"
                                    className={`ns-surface-tag-pin ${uncertain ? 'uncertain' : ''} ${isSelected ? 'selected' : ''}`}
                                    style={{ left: pos.x, top: pos.y }}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedId(inst.id);
                                    }}
                                >
                                    <span className="ns-surface-tag-dot" style={{ backgroundColor: colorForLabel(inst.label) }} />
                                    <span>{inst.label.replaceAll('_', ' ')}</span>
                                    {uncertain && <span className="ns-surface-tag-badge" title="Single-view or low-confidence estimate">?</span>}
                                </button>
                            );
                        })}
                    </div>
                )}

                <div className="ns-surface-hint">Drag to orbit · Scroll to zoom</div>
                {error && <div className="ns-surface-error" role="alert">{error}</div>}
            </div>

            {selectedInstance && (
                <div className="ns-surface-tag-detail" aria-live="polite">
                    <div>
                        <strong>{selectedInstance.label.replaceAll('_', ' ')}</strong> · {Math.round(selectedInstance.confidence * 100)}% confidence · {selectedInstance.supporting_views} view{selectedInstance.supporting_views === 1 ? '' : 's'}
                        {selectedInstance.single_view ? ' (single-view estimate)' : ''}
                        <small>
                            {tags3d?.metric ? 'Metric coordinates (m)' : 'Reconstruction-relative scale (not metric)'}
                            {selectedInstance.source_image_ids?.length ? ` · Photos: ${selectedInstance.source_image_ids.join(', ')}` : ''}
                        </small>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                        {onReview2D && (
                            <button type="button" className="ns-secondary-button" onClick={onReview2D}>
                                Edit in 2D review
                            </button>
                        )}
                        <button type="button" className="ns-secondary-button" onClick={() => setSelectedId(null)}>
                            Close
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
