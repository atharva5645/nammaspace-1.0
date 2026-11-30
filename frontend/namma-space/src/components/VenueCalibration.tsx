import { useEffect, useRef, useState } from 'react';
import type { FloorMapPosition, FloorMapTransform, Vec3Tuple, VenuePoi } from '../types/scene';

export type PointRole = 'none' | 'origin' | 'xAxis' | 'yAxis' | 'corner4' | 'poi' | 'walkable' | 'obstacle';
type PointChoice = PointRole | 'choose';
export type CalibrationPoint = { id: string; sceneId: string; name: string; position: Vec3Tuple; role: PointRole; category?: string; outline?: Vec3Tuple[] };
// Keep the original Playroom key so existing browser measurements remain available.
const storageKeyForScene = (sceneId: string) => sceneId === 'playroom'
    ? 'nammaspace:playroom-calibration-v1' : `nammaspace:calibration:${sceneId}:v1`;
const emptyMap = { origin: ['', '', ''], xAxis: ['', '', ''], yAxis: ['', '', ''], width: '', height: '' };
type DraftMap = typeof emptyMap;
const validRoles: PointRole[] = ['none', 'origin', 'xAxis', 'yAxis', 'corner4', 'poi', 'walkable', 'obstacle'];

function isPointForScene(value: unknown, sceneId: string): value is CalibrationPoint {
    if (!value || typeof value !== 'object') return false;
    const point = value as Partial<CalibrationPoint>;
    return typeof point.id === 'string' && typeof point.name === 'string' &&
        Array.isArray(point.position) && point.position.length === 3 && point.position.every(Number.isFinite) &&
        (point.sceneId === undefined || point.sceneId === sceneId);
}

function readPoints(sceneId: string): CalibrationPoint[] {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(storageKeyForScene(sceneId)) || '[]');
        return Array.isArray(value) ? value.filter((point): point is CalibrationPoint => isPointForScene(point, sceneId))
            .map((point) => ({ ...point, sceneId, role: validRoles.includes(point.role) ? point.role : 'none',
                category: typeof point.category === 'string' ? point.category : undefined,
                outline: Array.isArray(point.outline) && point.outline.length === 4 &&
                    point.outline.every((corner: unknown) => Array.isArray(corner) && corner.length === 3 && corner.every(Number.isFinite))
                    ? point.outline as Vec3Tuple[] : undefined })) : [];
    } catch { return []; }
}

function writePoints(sceneId: string, points: CalibrationPoint[]) {
    const key = storageKeyForScene(sceneId);
    const raw = localStorage.getItem(key);
    let existing: unknown;
    try { existing = JSON.parse(raw || '[]'); }
    catch { return; } // Do not overwrite unreadable browser data.
    const untouched = Array.isArray(existing) ? existing.filter((point) => !isPointForScene(point, sceneId)) : [];
    localStorage.setItem(key, JSON.stringify([...untouched, ...points]));
}

const format = (position: Vec3Tuple) => position.map((value) => value.toFixed(4)).join(', ');
const magnitude = (v: Vec3Tuple) => Math.hypot(...v);
const subtract = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3Tuple, b: Vec3Tuple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function parseDraftMap(draft: DraftMap): FloorMapTransform | null {
    const origin = draft.origin.map(Number), xAxis = draft.xAxis.map(Number), yAxis = draft.yAxis.map(Number);
    const width = Number(draft.width), height = Number(draft.height);
    const allEntered = [...draft.origin, ...draft.xAxis, ...draft.yAxis, draft.width, draft.height].every((value) => value.trim() !== '');
    const xLength = Math.hypot(...xAxis), yLength = Math.hypot(...yAxis);
    const axesDot = xAxis.reduce((sum, value, index) => sum + value * yAxis[index], 0);
    const valid = allEntered && [...origin, ...xAxis, ...yAxis, width, height].every(Number.isFinite) &&
        width > 0 && height > 0 && Math.abs(xLength - 1) < 0.02 && Math.abs(yLength - 1) < 0.02 && Math.abs(axesDot) < 0.05;
    return valid ? { origin: origin as Vec3Tuple, xAxis: xAxis as Vec3Tuple, yAxis: yAxis as Vec3Tuple, width, height } : null;
}

function projectToFloorMap(map: FloorMapTransform, world: Vec3Tuple): FloorMapPosition {
    const offset = subtract(world, map.origin);
    return [dot(offset, map.xAxis) / map.width, dot(offset, map.yAxis) / map.height];
}

/** Orthogonalize the approximate Y direction against X; never asserts a measured floor. */
function fitDraftMap(origin: Vec3Tuple, xEnd: Vec3Tuple, yEnd: Vec3Tuple): DraftMap | null {
    const x = subtract(xEnd, origin), y = subtract(yEnd, origin);
    const width = magnitude(x);
    if (width < 0.01) return null;
    const xAxis = x.map((value) => value / width) as Vec3Tuple;
    const alongX = dot(y, xAxis);
    const perpendicular = y.map((value, index) => value - alongX * xAxis[index]) as Vec3Tuple;
    const height = magnitude(perpendicular);
    if (height < 0.01 || height / magnitude(y) < 0.1) return null;
    return {
        origin: origin.map(String), xAxis: xAxis.map(String),
        yAxis: perpendicular.map((value) => String(value / height)),
        width: String(width), height: String(height)
    };
}

export function VenueCalibration({ sceneId, sceneName, onMapChange, onBoxHeightChange, onPointsChange, onActiveChange, selectedPoi, pickMode, onPickModeChange, pickDistance, onPickDistanceChange, pickedPosition, onClearPickedPosition }: {
    sceneId: string;
    sceneName: string;
    onMapChange: (map: FloorMapTransform | null) => void;
    onBoxHeightChange: (height: number | null) => void;
    onPointsChange: (sceneId: string, points: CalibrationPoint[]) => void;
    onActiveChange: (active: boolean) => void;
    selectedPoi: VenuePoi | null;
    pickMode: boolean;
    onPickModeChange: (active: boolean) => void;
    pickDistance: number;
    onPickDistanceChange: (distance: number) => void;
    pickedPosition: Vec3Tuple | null;
    onClearPickedPosition: () => void;
}) {
    const [active, setActive] = useState(false);
    const panelRef = useRef<HTMLElement>(null);
    const nameInputRef = useRef<HTMLInputElement>(null);
    const hadPickedRef = useRef(false);
    const [camera, setCamera] = useState<Vec3Tuple | null>(null);
    const [name, setName] = useState('');
    const [category, setCategory] = useState('');
    const [outlineName, setOutlineName] = useState('');
    const [outlineCategory, setOutlineCategory] = useState('');
    const [expandedPointId, setExpandedPointId] = useState<string | null>(null);
    const [workingPointsOpen, setWorkingPointsOpen] = useState(false);
    const [pickedRole, setPickedRole] = useState<PointChoice>('choose');
    const [points, setPoints] = useState(() => readPoints(sceneId));
    const [draft, setDraft] = useState<DraftMap>(emptyMap);
    const [boxHeight, setBoxHeight] = useState('');
    const [message, setMessage] = useState('');
    const [roles, setRoles] = useState<{ origin?: string; xAxis?: string; yAxis?: string }>(() => {
        const saved = readPoints(sceneId);
        return { origin: saved.find((point) => point.role === 'origin')?.id,
            xAxis: saved.find((point) => point.role === 'xAxis')?.id,
            yAxis: saved.find((point) => point.role === 'yAxis')?.id };
    });

    useEffect(() => { onActiveChange(active); }, [active, onActiveChange]);
    useEffect(() => {
        setOutlineName(selectedPoi?.coordinateStatus === 'draft' ? selectedPoi.name : '');
        setOutlineCategory(selectedPoi?.coordinateStatus === 'draft' ? selectedPoi.category : '');
        const draftPrefix = `${sceneId}-draft-`;
        setExpandedPointId(selectedPoi?.coordinateStatus === 'draft' && selectedPoi.id.startsWith(draftPrefix)
            ? selectedPoi.id.slice(draftPrefix.length) : null);
        if (selectedPoi?.coordinateStatus === 'draft') setWorkingPointsOpen(false);
    }, [selectedPoi?.id]);
    useEffect(() => {
        if (active && pickedPosition && !hadPickedRef.current) {
            panelRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
            nameInputRef.current?.focus({ preventScroll: true });
        }
        hadPickedRef.current = Boolean(pickedPosition);
    }, [active, pickedPosition]);
    useEffect(() => {
        const parsed = Number(boxHeight);
        onBoxHeightChange(boxHeight.trim() && Number.isFinite(parsed) && parsed > 0 ? parsed : null);
    }, [boxHeight, onBoxHeightChange]);
    useEffect(() => {
        if (!active) return;
        const sample = () => window.dispatchEvent(new CustomEvent('nammaspace:camera-position-request', {
            detail: { onPosition: (position: Vec3Tuple) => setCamera(position) }
        }));
        sample();
        const timer = window.setInterval(sample, 250);
        return () => window.clearInterval(timer);
    }, [active]);
    useEffect(() => { writePoints(sceneId, points); onPointsChange(sceneId, points); }, [sceneId, points, onPointsChange]);
    useEffect(() => {
        onMapChange(parseDraftMap(draft));
    }, [draft, onMapChange]);

    const originPoint = points.find((point) => point.id === roles.origin);
    const xEndPoint = points.find((point) => point.id === roles.xAxis);
    const yEndPoint = points.find((point) => point.id === roles.yAxis);
    useEffect(() => {
        if (!originPoint) { setDraft(emptyMap); return; }
        if (!xEndPoint || !yEndPoint) {
            const partial: DraftMap = { ...emptyMap, origin: originPoint.position.map(String) };
            if (xEndPoint) {
                const x = subtract(xEndPoint.position, originPoint.position), width = magnitude(x);
                if (width > 0.001) { partial.xAxis = x.map((value) => String(value / width)); partial.width = String(width); }
            }
            if (yEndPoint) {
                const y = subtract(yEndPoint.position, originPoint.position), height = magnitude(y);
                if (height > 0.001) { partial.yAxis = y.map((value) => String(value / height)); partial.height = String(height); }
            }
            setDraft(partial);
            return;
        }
        const fitted = fitDraftMap(originPoint.position, xEndPoint.position, yEndPoint.position);
        if (fitted) {
            setDraft(fitted);
            if (Math.abs(Number(fitted.xAxis[1])) > 0.2 || Math.abs(Number(fitted.yAxis[1])) > 0.2) {
                setMessage('The draft map tilts upward. Check that Origin, X end and Y end are on the floor at similar world Y values.');
            }
        } else {
            setDraft({ ...emptyMap, origin: originPoint.position.map(String) });
            setMessage('Choose three distinct points that are not in one straight line.');
        }
    }, [originPoint?.position, xEndPoint?.position, yEndPoint?.position]);

    const updateVector = (field: 'origin' | 'xAxis' | 'yAxis', index: number, value: string) =>
        setDraft((old) => ({ ...old, [field]: old[field].map((part, i) => i === index ? value : part) }));
    const usePoint = (point: CalibrationPoint, field: 'origin' | 'xAxis' | 'yAxis') => {
        if (field === 'origin') {
            setRoles({ origin: point.id });
            setDraft({ ...emptyMap, origin: point.position.map(String) });
            setPoints((old) => old.map((item) => ({ ...item, role: item.id === point.id ? 'origin' :
                item.role === 'poi' || item.role === 'walkable' || item.role === 'obstacle' ? item.role : 'none' })));
            return true;
        }
        if (draft.origin.some((part) => !part.trim())) { setMessage('Set the map origin first.'); return false; }
        const vector = subtract(point.position, draft.origin.map(Number) as Vec3Tuple);
        const length = magnitude(vector);
        if (length < 0.001) { setMessage('Choose a different point from the origin.'); return false; }
        setRoles((old) => ({ ...Object.fromEntries(Object.entries(old).filter(([key, id]) => key !== field && id !== point.id)), [field]: point.id }));
        setDraft((old) => ({ ...old, [field]: vector.map((part) => String(part / length)), [field === 'xAxis' ? 'width' : 'height']: String(length) }));
        setPoints((old) => old.map((item) => item.id === point.id ? { ...item, role: field } : item.role === field ? { ...item, role: 'none' } : item));
        setMessage('Axis derived from the selected point. Check that this point lies on the physical floor.');
        return true;
    };
    const changeRole = (point: CalibrationPoint, role: PointRole) => {
        if (role === 'origin' || role === 'xAxis' || role === 'yAxis') { usePoint(point, role); return; }
        if (role === 'corner4') {
            if (!roles.origin || !roles.xAxis || !roles.yAxis || [roles.origin, roles.xAxis, roles.yAxis].includes(point.id)) {
                setMessage('Save three separate Origin, X end and Y end points before assigning the fourth corner.');
                return;
            }
            setPoints((old) => old.map((item) => item.id === point.id ? { ...item, role: 'corner4' } :
                item.role === 'corner4' ? { ...item, role: 'none' } : item));
            setMessage('Fourth corner added to the draft outline. Check all four edges in the viewer.');
            return;
        }
        setRoles((old) => Object.fromEntries(Object.entries(old).filter(([, id]) => id !== point.id)));
        setPoints((old) => old.map((item) => item.id === point.id ? { ...item, role } : item));
        if (point.role === 'origin') setDraft(emptyMap);
        else if (point.role === 'xAxis') setDraft((old) => ({ ...old, xAxis: ['', '', ''], width: '' }));
        else if (point.role === 'yAxis') setDraft((old) => ({ ...old, yAxis: ['', '', ''], height: '' }));
    };
    const autoFit = () => {
        const origin = points.find((point) => point.id === roles.origin);
        const xEnd = points.find((point) => point.id === roles.xAxis);
        const yEnd = points.find((point) => point.id === roles.yAxis);
        if (!origin || !xEnd || !yEnd || new Set([origin.id, xEnd.id, yEnd.id]).size !== 3) {
            setMessage('Select three different saved points: Origin, X end, and Y end.');
            return;
        }
        const fitted = fitDraftMap(origin.position, xEnd.position, yEnd.position);
        if (!fitted) {
            setMessage('These points are too close together or nearly collinear. Record a different Y end.');
            return;
        }
        setDraft(fitted);
        setMessage('Perpendicular draft axes fitted. The Y end is projected sideways from X; inspect the white outline and correct floor height before verifying. Routing remains disabled.');
    };
    const copy = async (position: Vec3Tuple) => {
        try { await navigator.clipboard.writeText(`[${position.join(', ')}]`); setMessage('Coordinates copied.'); }
        catch { setMessage('Clipboard unavailable; select the coordinates shown below.'); }
    };
    const copyNavigationSetup = async () => {
        const map = parseDraftMap(draft);
        if (!map) { setMessage('Save a valid Origin, X end and Y end before exporting navigation data.'); return; }
        const poiDrafts = points.filter((point) => point.role === 'poi').map((point) => ({
            id: `${sceneId}-${point.name.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || point.id}`,
            name: point.name,
            category: point.category?.trim() || 'Uncategorized',
            viewerPosition: point.position,
            floorMapPosition: projectToFloorMap(map, point.position),
            viewpoint: null,
            coordinateStatus: 'draft',
            outlineWorld: point.outline ?? null,
            outlineFloor: point.outline?.map((corner) => projectToFloorMap(map, corner)) ?? null
        }));
        const collectPolygons = (role: 'walkable' | 'obstacle') => {
            const groups = new Map<string, CalibrationPoint[]>();
            points.filter((point) => point.role === role).forEach((point) => {
                const key = point.name.trim().toLocaleLowerCase();
                groups.set(key, [...(groups.get(key) ?? []), point]);
            });
            return [...groups.entries()].filter(([, vertices]) => vertices.length >= 3).map(([key, vertices]) => ({
                id: `${sceneId}-${role}-${key.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
                points: vertices.map((vertex) => projectToFloorMap(map, vertex.position))
            }));
        };
        const incompleteBoundaryGroups = (['walkable', 'obstacle'] as const).flatMap((role) => {
            const counts = new Map<string, number>();
            points.filter((point) => point.role === role).forEach((point) => counts.set(point.name, (counts.get(point.name) ?? 0) + 1));
            return [...counts.entries()].filter(([, count]) => count < 3).map(([areaName, count]) => ({ role, areaName, pointCount: count }));
        });
        const setup = {
            sceneId,
            verificationStatus: 'draft-unverified',
            map,
            walkableAreas: collectPolygons('walkable'),
            obstacles: collectPolygons('obstacle'),
            incompleteBoundaryGroups,
            poiDrafts,
            notes: [
                'Classify measured polygons as walkableAreas or obstacles before enabling navigation.',
                'Record a checked nearby viewpoint for every POI.',
                'Keep enabled false until the map, polygons, POIs, and routes are visually verified.'
            ],
            enabled: false
        };
        try {
            await navigator.clipboard.writeText(JSON.stringify(setup, null, 2));
            setMessage(`Navigation setup copied with ${poiDrafts.length} draft POI${poiDrafts.length === 1 ? '' : 's'}. It remains unverified and routing stays disabled.`);
        } catch {
            setMessage('Clipboard unavailable. Copy the map and POI coordinates from the Advanced fields instead.');
        }
    };
    const clearCoordinates = () => {
        if (!window.confirm(`Clear all saved ${sceneName} points and draft map coordinates in this browser? This cannot be undone.`)) return;
        setPoints([]);
        setExpandedPointId(null);
        setWorkingPointsOpen(false);
        setRoles({});
        setPickedRole('choose');
        setDraft(emptyMap);
        setBoxHeight('');
        onPickModeChange(false);
        onClearPickedPosition();
        setMessage('Saved points and draft coordinates cleared.');
    };
    const savePicked = (role: PointRole) => {
        if (!pickedPosition) return;
        const pointName = name.trim() || (role === 'origin' ? 'Origin' : role === 'xAxis' ? 'X end' : role === 'yAxis' ? 'Y end' : role === 'corner4' ? 'Fourth corner' : '');
        if (!pointName) { setMessage('Enter a name for this point.'); return; }
        if (role === 'poi' && !category.trim()) { setMessage('Enter a category for this POI.'); return; }
        if ((role === 'xAxis' || role === 'yAxis') && draft.origin.some((part) => !part.trim())) {
            setMessage('Save the floor origin first.'); return;
        }
        if ((role === 'xAxis' || role === 'yAxis') && magnitude(subtract(pickedPosition, draft.origin.map(Number) as Vec3Tuple)) < 0.001) {
            setMessage('Choose a different point from the origin.'); return;
        }
        if (role === 'corner4') {
            const corners = [roles.origin, roles.xAxis, roles.yAxis].map((id) => points.find((item) => item.id === id));
            if (corners.some((corner) => !corner) || corners.some((corner) => corner && magnitude(subtract(pickedPosition, corner.position)) < 0.001)) {
                setMessage('Save three distinct corners first, then pick a different fourth corner.'); return;
            }
        }
        const point: CalibrationPoint = { id: crypto.randomUUID(), sceneId, name: pointName, position: [...pickedPosition],
            role: role === 'poi' || role === 'corner4' || role === 'walkable' || role === 'obstacle' ? role : 'none',
            category: role === 'poi' ? category.trim() : undefined };
        setPoints((old) => [...old.map((item) => role === 'corner4' && item.role === 'corner4' ? { ...item, role: 'none' as const } : item), point]);
        setExpandedPointId(point.id);
        setWorkingPointsOpen(role !== 'poi');
        if (role === 'origin' || role === 'xAxis' || role === 'yAxis') usePoint(point, role);
        if (role !== 'walkable' && role !== 'obstacle') setName('');
        setCategory('');
        setPickedRole('choose');
        onPickModeChange(false);
        onClearPickedPosition();
        setMessage('Draft point saved. Check its position against the model before using it as verified data.');
    };
    const saveOutlinePoi = () => {
        const pointName = outlineName.trim(), pointCategory = outlineCategory.trim();
        if (!pointName || !pointCategory) { setMessage('Enter a POI name and category before saving the outline.'); return; }
        const origin = points.find((point) => point.id === roles.origin);
        const xEnd = points.find((point) => point.id === roles.xAxis);
        const yEnd = points.find((point) => point.id === roles.yAxis);
        if (!origin || !xEnd || !yEnd) { setMessage('Pick Origin, X end and Y end first.'); return; }
        const fitted = fitDraftMap(origin.position, xEnd.position, yEnd.position);
        if (!fitted) { setMessage('The first three corners cannot form a valid draft outline.'); return; }
        const fourth = points.find((point) => point.role === 'corner4');
        const base = fitted.origin.map(Number) as Vec3Tuple;
        const x = fitted.xAxis.map((part) => Number(part) * Number(fitted.width)) as Vec3Tuple;
        const y = fitted.yAxis.map((part) => Number(part) * Number(fitted.height)) as Vec3Tuple;
        const add = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
        const outline: Vec3Tuple[] = fourth
            ? [[...origin.position], [...xEnd.position], [...fourth.position], [...yEnd.position]]
            : [base, add(base, x), add(add(base, x), y), add(base, y)];
        const draftPrefix = `${sceneId}-draft-`;
        const selectedId = selectedPoi?.coordinateStatus === 'draft' && selectedPoi.id.startsWith(draftPrefix)
            ? selectedPoi.id.slice(draftPrefix.length) : null;
        const existing = points.find((point) => point.id === selectedId && point.role === 'poi');
        if (existing) {
            setPoints((old) => old.map((point) => point.id === existing.id
                ? { ...point, name: pointName, category: pointCategory, outline } : point));
            setExpandedPointId(existing.id);
            setWorkingPointsOpen(false);
            setMessage(`Outline saved to ${pointName} in this browser. It is still a draft.`);
        } else {
            const center: Vec3Tuple = [0, 1, 2].map((axis) =>
                outline.reduce((sum, corner) => sum + corner[axis], 0) / outline.length) as Vec3Tuple;
            const id = crypto.randomUUID();
            setPoints((old) => [...old, { id, sceneId, name: pointName, category: pointCategory,
                position: center, role: 'poi', outline }]);
            setExpandedPointId(id);
            setWorkingPointsOpen(false);
            setMessage(`${pointName} saved as a draft POI with its outline. The marker is at the corners' calculated center.`);
        }
    };

    const renderSavedPoint = (point: CalibrationPoint) =>
        <div className={`ns-calibration-point ${point.role === 'origin' ? 'is-origin' : ''}`} key={point.id}>
            <button type="button" className="ns-calibration-point-toggle" aria-expanded={expandedPointId === point.id}
                aria-controls={`calibration-point-${point.id}`} onClick={() => {
                    setExpandedPointId((current) => current === point.id ? null : point.id);
                    if (point.role === 'poi') setWorkingPointsOpen(false);
                }}>
                <span>{point.name || 'Unnamed point'}</span>
                <small>{point.role === 'poi' ? `POI · ${point.category || 'Uncategorized'}` : point.role === 'walkable' ? 'Walkable boundary' :
                    point.role === 'obstacle' ? 'Obstacle boundary' : point.role === 'corner4' ? 'Fourth corner' :
                    point.role === 'xAxis' ? 'X end' : point.role === 'yAxis' ? 'Y end' : point.role === 'origin' ? 'Origin' : 'Saved point'}</small>
                <span aria-hidden="true">{expandedPointId === point.id ? '−' : '+'}</span>
            </button>
            {expandedPointId === point.id && <div id={`calibration-point-${point.id}`} className="ns-calibration-point-details">
                <label>Name<input aria-label="Rename point" value={point.name} onChange={(e) => setPoints((old) => old.map((item) => item.id === point.id ? { ...item, name: e.target.value } : item))} /></label>
                <code>{point.role === 'poi' ? 'POI marker' : 'Point'}: {format(point.position)}</code>
                {point.outline && <div className="ns-calibration-poi-corners">
                    <strong>Saved outline corners</strong>
                    {(['Origin', 'X end', 'Fourth corner', 'Y end'] as const).map((label, index) =>
                        <code key={label}>{label}: {format(point.outline![index])}</code>)}
                    <p>These are a saved draft snapshot. Pick and save another outline to update this POI.</p>
                </div>}
                <label>Role<select aria-label={`${point.name} role`} value={point.role} onChange={(event) => changeRole(point, event.target.value as PointRole)}>
                    <option value="none">Saved point</option><option value="origin">Floor origin</option>
                    <option value="xAxis">X end</option><option value="yAxis">Y end</option><option value="corner4">Fourth corner (opposite Origin)</option>
                    <option value="walkable">Walkable boundary point</option><option value="obstacle">Obstacle boundary point</option><option value="poi">POI (draft)</option>
                </select></label>
                {point.role === 'poi' && <label>Category<input aria-label={`${point.name} category`} value={point.category ?? ''} onChange={(event) => setPoints((old) => old.map((item) => item.id === point.id ? { ...item, category: event.target.value } : item))} /></label>}
                <div><button type="button" onClick={() => void copy(point.position)}>Copy</button>
                    <button type="button" onClick={() => { changeRole(point, 'none'); setPoints((old) => old.filter((item) => item.id !== point.id)); setExpandedPointId(null); }}>Remove</button></div>
            </div>}
        </div>;

    return <section ref={panelRef} className="ns-calibration" aria-label={`${sceneName} coordinate calibration`} onPointerDown={(event) => event.stopPropagation()}>
        <button type="button" onClick={() => setActive((value) => !value)} aria-expanded={active}>
            {active ? 'Close coordinate calibration' : 'Open coordinate calibration'}
        </button>
        {active && <div className="ns-calibration-body">
            <strong>Current scene: {sceneName}</strong>
            <p>Pick and save draft points. Navigation stays disabled until the map is checked.</p>
            <label>1. Name this place or point (optional for floor points)<input ref={nameInputRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. cupboard" /></label>
            <button type="button" className="ns-calibration-pick" aria-pressed={pickMode} onClick={() => {
                if (document.pointerLockElement) document.exitPointerLock();
                onPickModeChange(!pickMode);
            }}>{pickMode ? 'Stop picking' : '+ Pick point'}</button>
            <p>{pickedPosition ? 'Coordinate selected. Choose its role below.' : pickMode ? 'Click the location in the room.' :
                `2. Click + Pick point for ${!roles.origin ? 'Origin' : !roles.xAxis ? 'X end' : !roles.yAxis ? 'Y end' : !points.some((point) => point.role === 'corner4') ? 'an optional fourth corner or a POI' : 'a POI or another point'}, then click the room.`}</p>
            <div className="ns-calibration-live ns-calibration-picked"><strong>Selected point · world X, Y, Z</strong>
                {pickedPosition && <button type="button" className="ns-calibration-cancel-pick" aria-label="Cancel selected point" title="Cancel selected point" onClick={() => {
                    onPickModeChange(false);
                    onClearPickedPosition();
                    setPickedRole('choose');
                    setMessage('Selected point canceled.');
                }}>×</button>}
                <code>{pickedPosition ? format(pickedPosition) : 'Nothing selected yet'}</code>
                <button type="button" disabled={!pickedPosition} onClick={() => pickedPosition && void copy(pickedPosition)}>Copy</button></div>
            <label>3. Choose where to store this coordinate
                <select value={pickedRole} disabled={!pickedPosition} onChange={(event) => {
                    const role = event.target.value as PointChoice;
                    setPickedRole(role);
                    if (role !== 'choose' && role !== 'poi') savePicked(role);
                }}>
                    <option value="choose">Select a role…</option>
                    <option value="origin">Floor-map Origin</option>
                    <option value="xAxis" disabled={!roles.origin}>Floor-map X end</option>
                    <option value="yAxis" disabled={!roles.xAxis}>Floor-map Y end</option>
                    <option value="corner4" disabled={!roles.yAxis}>Fourth corner (opposite Origin)</option>
                    <option value="walkable" disabled={!roles.yAxis || !name.trim()}>Walkable boundary point</option>
                    <option value="obstacle" disabled={!roles.yAxis || !name.trim()}>Obstacle boundary point</option>
                    <option value="none" disabled={!name.trim()}>Saved point</option>
                    <option value="poi">POI</option>
                </select>
            </label>
            {pickedRole === 'poi' && <label>POI category<input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="e.g. Bookshelf" /></label>}
            {pickedRole === 'poi' && <button type="button" disabled={!pickedPosition || !name.trim() || !category.trim()} onClick={() => savePicked('poi')}>Save draft POI</button>}
            {roles.yAxis && <div className="ns-calibration-boundary-help">
                <strong>Whole-room navigation boundary</strong>
                <p>Enter one area name, such as “Main floor”, then repeatedly pick points and choose Walkable boundary point. Use the same name for every corner in that polygon. Add at least three points; there is no maximum. Use Obstacle boundary point for tables, cupboards, walls, and other blocked regions.</p>
                <span>{points.filter((point) => point.role === 'walkable').length} walkable points · {points.filter((point) => point.role === 'obstacle').length} obstacle points</span>
            </div>}
            <h3>Saved POIs</h3>
            <p>Open a POI name to see its marker and saved outline coordinates.</p>
            <button type="button" className="ns-calibration-clear" onClick={clearCoordinates}
                disabled={!points.length && !pickedPosition && !boxHeight && ![...draft.origin, ...draft.xAxis, ...draft.yAxis, draft.width, draft.height].some(Boolean)}>
                Clear all coordinates
            </button>
            {!points.some((point) => point.role === 'poi') && <p>No saved POIs yet. Pick a point or save the current outline as a POI.</p>}
            {points.filter((point) => point.role === 'poi').map(renderSavedPoint)}
            <div className="ns-calibration-working-group">
                <button type="button" className="ns-calibration-working-toggle" aria-expanded={workingPointsOpen}
                    onClick={() => setWorkingPointsOpen((open) => !open)}>
                    Working calibration points ({points.filter((point) => point.role !== 'poi').length})
                    <span aria-hidden="true">{workingPointsOpen ? '−' : '+'}</span>
                </button>
                {workingPointsOpen && <div>
                    <p>These are the loose points for the current draft outline. Saved POI outlines stay under their POI names above.</p>
                    {points.filter((point) => point.role !== 'poi').map(renderSavedPoint)}
                </div>}
            </div>
            <p>{roles.origin ? draft.width && draft.height ? `Draft boundary is visible with ${points.some((point) => point.role === 'corner4') ? 'four picked corners' : 'three picked corners and one inferred corner'}. Check it against the model; routing stays disabled.` : 'Origin is marked. Add X end and Y end to preview the boundary.' : 'Save a Floor origin to begin the map.'}</p>
            <div className="ns-calibration-integration">
                <h3>Navigation integration</h3>
                <p>Copy the measured map and POIs as normalized draft data. Walkable areas, obstacles, POI viewpoints, and verification must still be completed before routing can be enabled.</p>
                <button type="button" disabled={!parseDraftMap(draft)} onClick={() => void copyNavigationSetup()}>
                    Copy navigation setup
                </button>
            </div>
            <div className="ns-calibration-outline-poi">
                <h3>Name and save this outline as a POI</h3>
                <p>{selectedPoi?.coordinateStatus === 'draft' ? `The outline will be saved to the selected POI, ${selectedPoi.name}.` : 'A new draft POI will be created at the calculated center of the corners.'}</p>
                <label>POI name<input value={outlineName} onChange={(event) => setOutlineName(event.target.value)} placeholder="e.g. cupboard" /></label>
                <label>Category<input value={outlineCategory} onChange={(event) => setOutlineCategory(event.target.value)} placeholder="e.g. Bookshelf" /></label>
                <button type="button" disabled={!roles.origin || !roles.xAxis || !roles.yAxis || !outlineName.trim() || !outlineCategory.trim()}
                    onClick={saveOutlinePoi}>Save outline as draft POI</button>
            </div>
            <details className="ns-calibration-advanced"><summary>Advanced: camera, depth and map fields</summary>
            <p>Gaussian splats do not provide an exact surface hit. Adjust depth and check points from another view. A camera coordinate is at eye height, not automatically on the floor.</p>
            <div className="ns-calibration-live"><strong>Live camera world X, Y, Z</strong><code>{camera ? format(camera) : 'Waiting for camera…'}</code>
                <button type="button" disabled={!camera} onClick={() => camera && void copy(camera)}>Copy</button></div>
            <button type="button" disabled={!camera || !name.trim()} onClick={() => {
                if (!camera || !name.trim()) return;
                setPoints((old) => [...old, { id: crypto.randomUUID(), sceneId, name: name.trim(), position: [...camera], role: 'none' }]); setName('');
            }}>Record current camera position</button>
            <label>Target distance from camera ({pickDistance.toFixed(2)} world units)
                <input type="range" min="0.1" max="10" step="0.05" value={pickDistance} onChange={(event) => onPickDistanceChange(Number(event.target.value))} />
                <input type="number" min="0.1" max="100" step="0.05" value={pickDistance} onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value) && value >= 0.1 && value <= 100) onPickDistanceChange(value);
                }} />
            </label>
            <h3>Adjust selected point coordinates</h3>
            {!expandedPointId && <p>Select a point by name above to edit its coordinates.</p>}
            {points.filter((point) => point.id === expandedPointId).map((point) => <div className="ns-calibration-point" key={`edit-${point.id}`}><strong>{point.name}</strong>
                <div className="ns-calibration-vector">{(['X', 'Y', 'Z'] as const).map((axis, index) => <label key={axis}>{axis}<input aria-label={`${point.name} ${axis}`} type="number" step="any" value={point.position[index]} onChange={(event) => {
                    const value = Number(event.target.value);
                    if (!event.target.value.trim() || !Number.isFinite(value)) return;
                    setPoints((old) => old.map((item) => item.id === point.id ? { ...item, position: item.position.map((part, i) => i === index ? value : part) as Vec3Tuple } : item));
                }} /></label>)}</div>
            </div>)}
            <h3>Draft floor map (world coordinates)</h3>
            <button type="button" onClick={autoFit} disabled={!roles.origin || !roles.xAxis || !roles.yAxis}>Auto-fit draft map from selected points</button>
            <p>Choose three distinct saved points using Origin, X end and Y end above. Auto-fit straightens the approximate Y direction; it does not locate the floor automatically.</p>
            {(['origin', 'xAxis', 'yAxis'] as const).map((field) => <div className="ns-calibration-vector" key={field}><strong>{field}</strong>
                {(['X', 'Y', 'Z'] as const).map((axis, index) => <label key={axis}>{axis}<input type="number" step="any" value={draft[field][index]} onChange={(e) => updateVector(field, index, e.target.value)} /></label>)}
            </div>)}
            {(['width', 'height'] as const).map((field) => <label key={field}>{field}<input type="number" min="0" step="any" value={draft[field]} onChange={(e) => setDraft((old) => ({ ...old, [field]: e.target.value }))} /></label>)}
            <label>Bounding box height above floor (world Y units)
                <input type="number" min="0" step="any" value={boxHeight} placeholder="Enter measured height" onChange={(event) => setBoxHeight(event.target.value)} />
            </label>
            <p>Enter a positive measured height to preview a 3D wireframe box above the draft floor rectangle. Leave it blank to show only the floor outline. The box is a visual guide, not a wall, obstacle, or walkable area.</p>
            <p>Preview appears when origin, orthogonal unit axes, and positive width/height are entered. The outline is a draft; routing stays disabled.</p>
            </details>
            {message && <p role="status">{message}</p>}
        </div>}
    </section>;
}
