import { lazy, Suspense, useCallback, useEffect, useState } from 'react';

import {
    getObjectTags3D,
    getSpatialArtifactUrl,
    getSpatialJob,
    submitObjectTagLifting
} from '../services/intakeApi';
import type { ObjectTags3DWorkspace, SpatialJob } from '../services/intakeApi';

const SurfacePreview3D = lazy(() => import('./SurfacePreview3D').then((module) => ({ default: module.SurfacePreview3D })));

export function LiftedTagsSection({
    projectId,
    refreshSignal,
    onReview2D
}: {
    projectId: string;
    refreshSignal: number;
    onReview2D?: () => void;
}) {
    const [ws, setWs] = useState<ObjectTags3DWorkspace | null>(null);
    const [loadedKey, setLoadedKey] = useState('');
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState('');
    const [loadedArtifact, setLoadedArtifact] = useState<{ reconJobId: string; kind: 'surface' | 'sparse'; url: string } | null>(null);

    const refresh = useCallback(async () => {
        try {
            const data = await getObjectTags3D(projectId);
            setWs(data);
            setError('');
            setLoadedKey(`${projectId}:${refreshSignal}`);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not load 3D object tag status.');
            setLoadedKey(`${projectId}:${refreshSignal}`);
        }
    }, [projectId, refreshSignal]);

    useEffect(() => {
        let cancelled = false;
        getObjectTags3D(projectId)
            .then((data) => {
                if (!cancelled) {
                    setWs(data);
                    setError('');
                    setLoadedKey(`${projectId}:${refreshSignal}`);
                }
            })
            .catch((reason) => {
                if (!cancelled) {
                    setError(reason instanceof Error ? reason.message : 'Could not load 3D object tag status.');
                    setLoadedKey(`${projectId}:${refreshSignal}`);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [projectId, refreshSignal]);

    const activeJob: SpatialJob | null = ws?.latest_job ?? null;
    const jobId = activeJob?.job_id ?? '';
    const jobStatus = activeJob?.status ?? '';

    useEffect(() => {
        if (!jobId || !['queued', 'running'].includes(jobStatus)) return;
        let stopped = false;
        let timer = 0;
        const poll = async () => {
            try {
                const updated = await getSpatialJob(jobId);
                if (stopped) return;
                setWs((current) => (current ? { ...current, latest_job: updated } : current));
                if (['completed', 'failed', 'cancelled'].includes(updated.status)) {
                    await refresh();
                    return;
                }
            } catch {
                // Retry polling across brief transient interruptions.
            }
            if (!stopped) timer = window.setTimeout(poll, 3000);
        };
        timer = window.setTimeout(poll, 2000);
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, [jobId, jobStatus, refresh]);

    const reconJobId = ws?.reconstruction_job_id ?? '';
    const surfaceAvailable = Boolean(ws?.surface_available);
    const sparseAvailable = Boolean(ws?.sparse_available);

    useEffect(() => {
        if (!reconJobId || (!surfaceAvailable && !sparseAvailable)) return;
        let cancelled = false;
        let createdUrl = '';
        const kind: 'surface' | 'sparse' = surfaceAvailable ? 'surface' : 'sparse';
        const artifactName = surfaceAvailable ? 'surface_mesh' : 'sparse_points';
        void getSpatialArtifactUrl(reconJobId, artifactName)
            .then((url) => {
                createdUrl = url;
                if (cancelled) {
                    URL.revokeObjectURL(url);
                    return;
                }
                setLoadedArtifact({ reconJobId, kind, url });
            })
            .catch(() => {
                // Leave preview optional if artifact cannot be loaded.
            });
        return () => {
            cancelled = true;
            if (createdUrl) URL.revokeObjectURL(createdUrl);
        };
    }, [reconJobId, sparseAvailable, surfaceAvailable]);

    const surfaceUrl = reconJobId && loadedArtifact?.reconJobId === reconJobId && loadedArtifact.kind === 'surface' ? loadedArtifact.url : '';
    const sparseUrl = reconJobId && loadedArtifact?.reconJobId === reconJobId && loadedArtifact.kind === 'sparse' ? loadedArtifact.url : '';

    const handlePlaceTags3D = async () => {
        setStarting(true);
        setError('');
        try {
            const job = await submitObjectTagLifting(projectId);
            setWs((current) => (current ? { ...current, latest_job: job } : current));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not start 3D tag placement.');
        } finally {
            setStarting(false);
        }
    };

    const loading = loadedKey !== `${projectId}:${refreshSignal}`;
    const isRunning = Boolean(activeJob && ['queued', 'running'].includes(activeJob.status));
    const staleRevision = Boolean(ws?.document && ws.document.source_tags_revision !== ws.latest_tags_revision);
    const warnings = ws?.document?.warnings ?? [];

    return (
        <section className="ns-lifted-section" aria-live="polite">
            <div className="ns-lifted-head">
                <div>
                    <h4>3D scene &amp; object labels</h4>
                    <p>
                        {!ws?.has_reconstruction
                            ? 'Needs completed 3D reconstruction first before placing object tags in 3D.'
                            : !ws.has_object_tags
                                ? 'Run object tagging above first, then lift those labels into 3D.'
                                : ws.document
                                    ? `${ws.document.instances.length} 3D object tag(s) · ${ws.document.metric ? 'metric scale' : 'reconstruction-relative scale (not metric)'}${staleRevision ? ' · 2D tags edited since last lift' : ''}`
                                    : 'Ready to project reviewed 2D tags into the reconstructed 3D scene.'}
                    </p>
                </div>
                <button
                    type="button"
                    className="ns-primary-button"
                    disabled={loading || starting || isRunning || !ws?.ready_for_lifting}
                    onClick={() => void handlePlaceTags3D()}
                >
                    {starting ? 'Queuing…' : isRunning ? 'Placing tags in 3D…' : ws?.document ? 'Re-place tags in 3D' : 'Place tags in 3D'}
                </button>
            </div>

            {activeJob && (
                <div className="ns-tags-status-bar">
                    <span>
                        <strong>3D lifting job:</strong> {activeJob.status}
                        {activeJob.result?.output?.message ? ` · ${activeJob.result.output.message}` : ''}
                        {activeJob.status === 'failed' && activeJob.error_code ? ` · ${activeJob.error_code}` : ''}
                    </span>
                </div>
            )}

            {error && <div className="ns-submit-error" role="alert" style={{ marginTop: 10 }}>{error}</div>}

            {warnings.length > 0 && (
                <details style={{ marginTop: 8, fontSize: 12, color: '#71563d' }}>
                    <summary>Lifting warnings ({warnings.length})</summary>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                        {warnings.map((w, idx) => <li key={`${idx}-${w}`}>{w}</li>)}
                    </ul>
                </details>
            )}

            {(surfaceUrl || sparseUrl || ws?.document) && (
                <Suspense fallback={<div className="ns-preflight-result">Loading interactive 3D preview…</div>}>
                    <SurfacePreview3D
                        src={surfaceUrl || undefined}
                        sparseSrc={sparseUrl || undefined}
                        tags3d={ws?.document ?? null}
                        onReview2D={onReview2D}
                    />
                </Suspense>
            )}
        </section>
    );
}
