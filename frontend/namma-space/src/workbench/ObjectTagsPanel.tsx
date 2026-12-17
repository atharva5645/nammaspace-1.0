import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';

import {
    getObjectTags,
    getProjectImageUrl,
    getSpatialJob,
    saveObjectTagRevision,
    submitObjectTagging
} from '../services/intakeApi';
import type {
    ObjectTagDetection,
    ObjectTagImage,
    ObjectTagsWorkspace,
    SpatialJob
} from '../services/intakeApi';

import { colorForLabel } from './tagColors';

import './object-tags.css';

function buildManualId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `det-manual-${crypto.randomUUID().slice(0, 8)}`;
    }
    return `det-manual-${Date.now().toString(36)}`;
}

export function ObjectTagsPanel({ projectId, preflightReady, onTagsUpdated }: { projectId: string; preflightReady: boolean; onTagsUpdated?: () => void }) {
    const [workspace, setWorkspace] = useState<ObjectTagsWorkspace | null>(null);
    const [workingImages, setWorkingImages] = useState<ObjectTagImage[]>([]);
    const [error, setError] = useState('');
    const [starting, setStarting] = useState(false);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [optIn, setOptIn] = useState(false);
    const [selectedImageId, setSelectedImageId] = useState('');
    const [selectedDetectionId, setSelectedDetectionId] = useState<string | null>(null);
    const [hiddenLabels, setHiddenLabels] = useState<Record<string, boolean>>({});
    const [drawMode, setDrawMode] = useState(false);
    const [dragStart, setDragStart] = useState<[number, number] | null>(null);
    const [dragCurrent, setDragCurrent] = useState<[number, number] | null>(null);
    const [customModeForId, setCustomModeForId] = useState<string | null>(null);
    const [customRename, setCustomRename] = useState('');
    const [loadedPhoto, setLoadedPhoto] = useState<{ uploadId: string; url: string } | null>(null);
    const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const onTagsUpdatedRef = useRef(onTagsUpdated);
    useEffect(() => {
        onTagsUpdatedRef.current = onTagsUpdated;
    }, [onTagsUpdated]);

    const applyWorkspace = useCallback((data: ObjectTagsWorkspace) => {
        setWorkspace(data);
        setOptIn(data.external_vision_opt_in);
        const imgs = data.document?.images ?? [];
        setWorkingImages(imgs);
        setSelectedImageId((current) => (current && imgs.some((img) => img.image_id === current) ? current : imgs[0]?.image_id ?? ''));
        setSelectedDetectionId(null);
        setCustomModeForId(null);
        setDirty(false);
        setLoadedProjectId(data.project_id);
    }, []);

    const refreshWorkspace = useCallback(async () => {
        setError('');
        try {
            applyWorkspace(await getObjectTags(projectId));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not load object tags.');
            setLoadedProjectId(projectId);
        }
    }, [applyWorkspace, projectId]);

    useEffect(() => {
        let cancelled = false;
        getObjectTags(projectId)
            .then((data) => {
                if (!cancelled) {
                    setError('');
                    applyWorkspace(data);
                }
            })
            .catch((reason) => {
                if (!cancelled) {
                    setError(reason instanceof Error ? reason.message : 'Could not load object tags.');
                    setLoadedProjectId(projectId);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [applyWorkspace, projectId]);

    const loading = loadedProjectId !== projectId;
    const activeJob: SpatialJob | null = workspace?.latest_job ?? null;
    const activeJobId = activeJob?.job_id ?? '';
    const activeJobStatus = activeJob?.status ?? '';
    useEffect(() => {
        if (!activeJobId || !['queued', 'running'].includes(activeJobStatus)) return;
        let stopped = false;
        let timer = 0;
        const poll = async () => {
            try {
                const updated = await getSpatialJob(activeJobId);
                if (stopped) return;
                setWorkspace((current) => (current ? { ...current, latest_job: updated } : current));
                if (['completed', 'failed', 'cancelled'].includes(updated.status)) {
                    await refreshWorkspace();
                    onTagsUpdatedRef.current?.();
                    return;
                }
            } catch {
                // Keep polling through brief transient network interruptions.
            }
            if (!stopped) timer = window.setTimeout(poll, 3000);
        };
        timer = window.setTimeout(poll, 2500);
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, [activeJobId, activeJobStatus, refreshWorkspace]);

    const currentImage = useMemo(
        () => workingImages.find((img) => img.image_id === selectedImageId) ?? workingImages[0] ?? null,
        [workingImages, selectedImageId]
    );

    const activeUploadId = currentImage?.upload_id ?? '';
    useEffect(() => {
        if (!activeUploadId) return;
        let cancelled = false;
        let objectUrl = '';
        void getProjectImageUrl(projectId, activeUploadId)
            .then((url) => {
                objectUrl = url;
                if (!cancelled) {
                    setLoadedPhoto({ uploadId: activeUploadId, url });
                } else {
                    URL.revokeObjectURL(url);
                }
            })
            .catch((reason) => {
                if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not load room photo.');
            });
        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [projectId, activeUploadId]);

    const imageUrl = activeUploadId && loadedPhoto?.uploadId === activeUploadId ? loadedPhoto.url : '';
    const imageLoading = Boolean(activeUploadId && loadedPhoto?.uploadId !== activeUploadId);

    const selectedDetection = useMemo(
        () => currentImage?.detections.find((det) => det.id === selectedDetectionId) ?? null,
        [currentImage, selectedDetectionId]
    );

    const renameChoice = useMemo(() => {
        if (!selectedDetection) return '';
        if (customModeForId === selectedDetection.id) return '__custom__';
        const vocab = workspace?.vocabulary ?? [];
        return vocab.includes(selectedDetection.canonical_label) ? selectedDetection.canonical_label : '__custom__';
    }, [customModeForId, selectedDetection, workspace?.vocabulary]);

    const selectDetection = (det: ObjectTagDetection | null) => {
        setSelectedDetectionId(det?.id ?? null);
        if (!det) {
            setCustomModeForId(null);
            setCustomRename('');
            return;
        }
        const vocab = workspace?.vocabulary ?? [];
        if (vocab.includes(det.canonical_label)) {
            setCustomModeForId(null);
            setCustomRename('');
        } else {
            setCustomModeForId(det.id);
            setCustomRename(det.canonical_label);
        }
    };

    const allLabels = useMemo(() => {
        const set = new Set<string>();
        workingImages.forEach((img) => img.detections.forEach((det) => set.add(det.canonical_label)));
        return [...set].sort();
    }, [workingImages]);

    const visibleDetections = useMemo(
        () => (currentImage?.detections ?? []).filter((det) => !hiddenLabels[det.canonical_label]),
        [currentImage, hiddenLabels]
    );

    const handleDetectObjects = async () => {
        if (!workspace) return;
        setStarting(true);
        setError('');
        try {
            const job = await submitObjectTagging(projectId, workspace.requires_external_opt_in ? optIn : undefined);
            setWorkspace((current) => (current ? {
                ...current,
                latest_job: job,
                external_vision_opt_in: workspace.requires_external_opt_in ? optIn : current.external_vision_opt_in
            } : current));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not start object detection.');
        } finally {
            setStarting(false);
        }
    };

    const mutateCurrentDetections = (updater: (detections: ObjectTagDetection[]) => ObjectTagDetection[]) => {
        if (!currentImage) return;
        setWorkingImages((prev) => prev.map((img) => (img.image_id === currentImage.image_id ? { ...img, detections: updater(img.detections) } : img)));
        setDirty(true);
    };

    const handleAcceptSelected = () => {
        if (!selectedDetection) return;
        mutateCurrentDetections((list) => list.map((det) => (det.id === selectedDetection.id ? { ...det, status: 'accepted' } : det)));
    };

    const handleRenameSelected = (nextLabel: string) => {
        const cleaned = nextLabel.trim().toLowerCase();
        if (!selectedDetection || !cleaned) return;
        mutateCurrentDetections((list) => list.map((det) => (det.id === selectedDetection.id ? { ...det, canonical_label: cleaned, status: 'edited' } : det)));
    };

    const handleDeleteSelected = () => {
        if (!selectedDetection) return;
        mutateCurrentDetections((list) => list.filter((det) => det.id !== selectedDetection.id));
        selectDetection(null);
    };

    const normalizedPointerCoords = (event: PointerEvent<HTMLDivElement>): [number, number] | null => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
        return [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
    };

    const handleStagePointerDown = (event: PointerEvent<HTMLDivElement>) => {
        if (!drawMode || !currentImage) return;
        const pt = normalizedPointerCoords(event);
        if (!pt) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragStart(pt);
        setDragCurrent(pt);
    };

    const handleStagePointerMove = (event: PointerEvent<HTMLDivElement>) => {
        if (!drawMode || !dragStart) return;
        const pt = normalizedPointerCoords(event);
        if (pt) setDragCurrent(pt);
    };

    const handleStagePointerUp = (event: PointerEvent<HTMLDivElement>) => {
        if (!drawMode || !dragStart || !dragCurrent || !currentImage) {
            setDragStart(null);
            setDragCurrent(null);
            return;
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        const x0 = Math.min(dragStart[0], dragCurrent[0]);
        const y0 = Math.min(dragStart[1], dragCurrent[1]);
        const x1 = Math.max(dragStart[0], dragCurrent[0]);
        const y1 = Math.max(dragStart[1], dragCurrent[1]);
        setDragStart(null);
        setDragCurrent(null);
        if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return;

        const defaultLabel = workspace?.vocabulary[0] ?? 'other';
        const created: ObjectTagDetection = {
            id: buildManualId(),
            canonical_label: defaultLabel,
            raw_label: defaultLabel,
            bbox_norm: [x0, y0, x1, y1],
            confidence: 1.0,
            source: 'manual',
            status: 'edited'
        };
        mutateCurrentDetections((list) => [...list, created]);
        selectDetection(created);
        setDrawMode(false);
    };

    const handleSaveRevision = async () => {
        if (!workspace) return;
        setSaving(true);
        setError('');
        try {
            const saved = await saveObjectTagRevision(projectId, {
                parent_revision: workspace.revision,
                review_state: 'reviewed',
                images: workingImages
            });
            setWorkspace(saved);
            setWorkingImages(saved.document?.images ?? []);
            setDirty(false);
            onTagsUpdated?.();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not save tag review.');
        } finally {
            setSaving(false);
        }
    };

    const jobRunning = Boolean(activeJob && ['queued', 'running'].includes(activeJob.status));
    const canDetect = Boolean(
        preflightReady &&
        workspace?.preflight_completed &&
        !starting &&
        !jobRunning &&
        (!workspace.requires_external_opt_in || optIn)
    );

    if (loading) {
        return (
            <section className="ns-tags-panel" aria-live="polite">
                <div className="ns-tags-head">
                    <div>
                        <h3>Room object tagging</h3>
                        <p>Loading detected furniture and room items…</p>
                    </div>
                </div>
            </section>
        );
    }

    const totalDetections = workingImages.reduce((sum, img) => sum + img.detections.length, 0);
    const jobErrors = workspace?.document?.errors ?? activeJob?.result?.output?.errors ?? [];

    return (
        <section className="ns-tags-panel" aria-live="polite">
            <div className="ns-tags-head">
                <div>
                    <h3>Room object tagging</h3>
                    <p>
                        Detect furniture and room items across uploaded photos, then accept, rename, remove, or add missing boxes.
                    </p>
                </div>
                <div className="ns-tags-actions">
                    <button
                        type="button"
                        className="ns-primary-button"
                        disabled={!canDetect}
                        onClick={() => void handleDetectObjects()}
                    >
                        {starting ? 'Queuing…' : jobRunning ? 'Detecting…' : workspace?.document ? 'Re-run detection' : 'Detect objects'}
                    </button>
                </div>
            </div>

            {workspace?.requires_external_opt_in && (
                <label className="ns-tags-optin">
                    <input
                        type="checkbox"
                        checked={optIn}
                        onChange={(event) => setOptIn(event.target.checked)}
                    />
                    <span>
                        Allow sending this project&apos;s room photos to the configured external Gemini API for object tagging.
                    </span>
                </label>
            )}

            {activeJob && (
                <div className="ns-tags-status-bar">
                    <span>
                        <strong>Tagging job:</strong> {activeJob.status}
                        {activeJob.result?.output?.message ? ` · ${activeJob.result.output.message}` : ''}
                        {activeJob.status === 'failed' && activeJob.error_code ? ` · ${activeJob.error_code}` : ''}
                    </span>
                    {workspace && workspace.review_state !== 'none' && (
                        <span>
                            Revision {workspace.revision} · <span className={`ns-tags-chip ${workspace.review_state === 'proposed' ? 'proposed' : 'accepted'}`}>{workspace.review_state}</span>
                        </span>
                    )}
                </div>
            )}

            {error && <div className="ns-submit-error" role="alert" style={{ marginTop: 10 }}>{error}</div>}

            {jobErrors.length > 0 && (
                <div className="ns-tags-errors" role="alert">
                    <strong>Per-image tagging errors ({jobErrors.length})</strong>
                    <ul>
                        {jobErrors.map((item) => (
                            <li key={item.image_id}><code>{item.image_id}</code>: {item.message}</li>
                        ))}
                    </ul>
                </div>
            )}

            {!workspace?.preflight_completed && (
                <div className="ns-tags-status-bar">
                    <span>Complete capture preflight first before running object detection.</span>
                </div>
            )}

            {workspace?.preflight_completed && !workspace.document && !jobRunning && activeJob?.status !== 'failed' && (
                <div className="ns-tags-status-bar">
                    <span>No object tags yet. Click &ldquo;Detect objects&rdquo; to propose bounding boxes for review.</span>
                </div>
            )}

            {workingImages.length > 0 && (
                <>
                    <div className="ns-tags-photo-tabs" role="tablist" aria-label="Tagged room photos">
                        {workingImages.map((img) => (
                            <button
                                key={img.image_id}
                                type="button"
                                role="tab"
                                aria-selected={img.image_id === currentImage?.image_id}
                                className={`ns-tags-photo-tab ${img.image_id === currentImage?.image_id ? 'active' : ''}`}
                                onClick={() => {
                                    setSelectedImageId(img.image_id);
                                    selectDetection(null);
                                }}
                            >
                                <span>{img.side ? `Side ${img.side.slice(-1)}` : img.image_id}</span>
                                <small>({img.detections.length})</small>
                            </button>
                        ))}
                    </div>

                    {allLabels.length > 0 && (
                        <div className="ns-tags-label-filters" aria-label="Filter detections by label">
                            {allLabels.map((label) => {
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

                    <div className="ns-tags-workspace-grid">
                        <div
                            ref={stageRef}
                            className={`ns-tags-stage ${drawMode ? 'draw-mode' : ''}`}
                            onPointerDown={handleStagePointerDown}
                            onPointerMove={handleStagePointerMove}
                            onPointerUp={handleStagePointerUp}
                        >
                            {imageLoading && !imageUrl ? (
                                <div className="ns-tags-stage-loading">Loading photo…</div>
                            ) : imageUrl ? (
                                <>
                                    <img src={imageUrl} alt={currentImage?.filename || 'Tagged room photo'} draggable={false} />
                                    <svg className="ns-tags-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Detected object overlays">
                                        {visibleDetections.map((det) => {
                                            const [x0, y0, x1, y1] = det.bbox_norm;
                                            const color = colorForLabel(det.canonical_label);
                                            const isSelected = det.id === selectedDetectionId;
                                            const rx = x0 * 1000;
                                            const ry = y0 * 1000;
                                            const rw = Math.max(4, (x1 - x0) * 1000);
                                            const rh = Math.max(4, (y1 - y0) * 1000);
                                            return (
                                                <g
                                                    key={det.id}
                                                    style={{ cursor: drawMode ? 'crosshair' : 'pointer' }}
                                                    onClick={(event) => {
                                                        if (drawMode) return;
                                                        event.stopPropagation();
                                                        selectDetection(det);
                                                    }}
                                                >
                                                    {det.polygon_norm && det.polygon_norm.length >= 3 && (
                                                        <polygon
                                                            points={det.polygon_norm.map(([px, py]) => `${px * 1000},${py * 1000}`).join(' ')}
                                                            fill={color}
                                                            fillOpacity={isSelected ? 0.28 : 0.14}
                                                            stroke={color}
                                                            strokeWidth={isSelected ? 3 : 2}
                                                            vectorEffect="non-scaling-stroke"
                                                        />
                                                    )}
                                                    <rect
                                                        x={rx}
                                                        y={ry}
                                                        width={rw}
                                                        height={rh}
                                                        fill={color}
                                                        fillOpacity={isSelected ? 0.18 : 0.06}
                                                        stroke={color}
                                                        strokeWidth={isSelected ? 3 : 2}
                                                        vectorEffect="non-scaling-stroke"
                                                    />
                                                </g>
                                            );
                                        })}
                                        {dragStart && dragCurrent && (
                                            <rect
                                                x={Math.min(dragStart[0], dragCurrent[0]) * 1000}
                                                y={Math.min(dragStart[1], dragCurrent[1]) * 1000}
                                                width={Math.abs(dragCurrent[0] - dragStart[0]) * 1000}
                                                height={Math.abs(dragCurrent[1] - dragStart[1]) * 1000}
                                                fill="#24745f"
                                                fillOpacity={0.2}
                                                stroke="#24745f"
                                                strokeWidth={2}
                                                strokeDasharray="6 4"
                                                vectorEffect="non-scaling-stroke"
                                            />
                                        )}
                                    </svg>
                                    <div className={`ns-tags-badge-layer ${drawMode ? 'draw-mode' : ''}`}>
                                        {visibleDetections.map((det) => {
                                            const [x0, y0, x1] = det.bbox_norm;
                                            const color = colorForLabel(det.canonical_label);
                                            const isSelected = det.id === selectedDetectionId;
                                            const insideTop = y0 < 0.08;
                                            const alignRight = x0 > 0.72;
                                            const labelText = `${det.canonical_label.replaceAll('_', ' ')} (${Math.round(det.confidence * 100)}%)`;
                                            return (
                                                <button
                                                    key={`label-${det.id}`}
                                                    type="button"
                                                    className={`ns-tags-box-label ${insideTop ? 'inside-top' : 'above-top'} ${isSelected ? 'selected' : ''}`}
                                                    style={{
                                                        left: alignRight ? undefined : `${x0 * 100}%`,
                                                        right: alignRight ? `${Math.max(0, (1 - x1) * 100)}%` : undefined,
                                                        top: `${y0 * 100}%`,
                                                        backgroundColor: color
                                                    }}
                                                    onClick={(event) => {
                                                        if (drawMode) return;
                                                        event.stopPropagation();
                                                        selectDetection(det);
                                                    }}
                                                >
                                                    {labelText}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </>
                            ) : (
                                <div className="ns-tags-stage-loading">Photo preview unavailable.</div>
                            )}
                        </div>

                        <aside className="ns-tags-sidebar">
                            <div className="ns-tags-toolbar">
                                <button
                                    type="button"
                                    className={drawMode ? 'ns-primary-button' : 'ns-secondary-button'}
                                    onClick={() => setDrawMode((prev) => !prev)}
                                >
                                    {drawMode ? 'Cancel draw' : '+ Add box'}
                                </button>
                                <span style={{ fontSize: 11, color: '#6b6259', alignSelf: 'center' }}>
                                    {drawMode ? 'Drag across the photo to add a tag' : `${currentImage?.detections.length ?? 0} in photo · ${totalDetections} total`}
                                </span>
                            </div>

                            <div className="ns-tags-list">
                                {visibleDetections.map((det) => (
                                    <button
                                        key={det.id}
                                        type="button"
                                        className={`ns-tags-item ${det.id === selectedDetectionId ? 'selected' : ''}`}
                                        onClick={() => selectDetection(det)}
                                    >
                                        <span className="ns-tags-item-left">
                                            <span className="ns-tags-swatch" style={{ backgroundColor: colorForLabel(det.canonical_label) }} />
                                            <strong>{det.canonical_label.replaceAll('_', ' ')}</strong>
                                        </span>
                                        <span className={`ns-tags-chip ${det.status}`}>{det.status}</span>
                                    </button>
                                ))}
                                {visibleDetections.length === 0 && (
                                    <p style={{ fontSize: 12, color: '#786e65', margin: 0 }}>
                                        No visible tags on this photo. Use &ldquo;+ Add box&rdquo; or adjust label filters.
                                    </p>
                                )}
                            </div>

                            {selectedDetection && (
                                <div className="ns-tags-editor">
                                    <label>
                                        Label ({selectedDetection.raw_label !== selectedDetection.canonical_label ? `raw: ${selectedDetection.raw_label}` : selectedDetection.source})
                                        <select
                                            aria-label="Tag label"
                                            value={renameChoice}
                                            onChange={(event) => {
                                                const next = event.target.value;
                                                if (next === '__custom__') {
                                                    setCustomModeForId(selectedDetection.id);
                                                    setCustomRename(selectedDetection.canonical_label);
                                                } else {
                                                    setCustomModeForId(null);
                                                    handleRenameSelected(next);
                                                }
                                            }}
                                        >
                                            {(workspace?.vocabulary ?? []).map((item) => (
                                                <option key={item} value={item}>{item.replaceAll('_', ' ')}</option>
                                            ))}
                                            <option value="__custom__">Custom label…</option>
                                        </select>
                                    </label>
                                    {renameChoice === '__custom__' && (
                                        <div style={{ display: 'flex', gap: 6 }}>
                                            <input
                                                aria-label="Custom tag label"
                                                value={customRename}
                                                onChange={(event) => setCustomRename(event.target.value)}
                                                placeholder="Enter label"
                                            />
                                            <button
                                                type="button"
                                                className="ns-secondary-button"
                                                onClick={() => handleRenameSelected(customRename)}
                                            >
                                                Apply
                                            </button>
                                        </div>
                                    )}
                                    <div className="ns-tags-editor-buttons">
                                        <button type="button" className="ns-secondary-button" onClick={handleAcceptSelected}>
                                            Accept
                                        </button>
                                        <button type="button" className="ns-tags-danger-button" onClick={handleDeleteSelected}>
                                            Delete
                                        </button>
                                    </div>
                                </div>
                            )}

                            <div className="ns-tags-save-row">
                                <small>{dirty ? 'Unsaved review edits' : workspace?.revision ? `Saved revision ${workspace.revision}` : 'Not yet saved'}</small>
                                <button
                                    type="button"
                                    className="ns-primary-button"
                                    disabled={saving}
                                    onClick={() => void handleSaveRevision()}
                                >
                                    {saving ? 'Saving…' : 'Save review'}
                                </button>
                            </div>
                        </aside>
                    </div>
                </>
            )}
        </section>
    );
}
