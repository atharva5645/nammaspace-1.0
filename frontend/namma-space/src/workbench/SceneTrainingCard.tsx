import { useEffect, useRef, useState } from 'react';

import { addVideo, cancelSpatialJob, getSpatialJob, submitSceneTraining   } from '../services/intakeApi';
import type { SavedProjectWorkspace, SpatialJob } from '../services/intakeApi';
import './scene-training.css';

const ERROR_MESSAGES: Record<string, string> = {
    training_tools_missing: 'The training tools are not set up on the worker computer. Run "python pipeline/video_to_scene.py --check" there to see what is missing.',
    scene_video_missing: 'The uploaded video could not be found. Add it again.',
    scene_video_unreadable: 'The video could not be opened. Export it as MP4 and add it again.',
    scene_video_too_blurry: 'Too few frames were sharp enough. Film again more slowly, in better light.',
    scene_frames_failed: 'Frames could not be taken from the video. Export it as MP4 and add it again.',
    scene_cameras_not_found: 'The camera path could not be worked out. Film again slowly, keeping the same objects in view as you move.',
    scene_cameras_failed: 'The camera path could not be worked out. Film again slowly, keeping the same objects in view as you move.',
    scene_out_of_gpu_memory: 'The graphics card ran out of memory. Use Draft quality, or train on a bigger GPU.',
    scene_training_interrupted: 'Training was interrupted several times. Check the worker computer, then try again.'
};

const isActive = (job: SpatialJob | null) => Boolean(job && ['queued', 'running'].includes(job.status));
const message = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;

/** Turns a project's uploaded video into a walkable 3D scene and follows the training job. */
export function SceneTrainingCard({ project, onVideoAdded }: { project: SavedProjectWorkspace; onVideoAdded: () => void }) {
    const [job, setJob] = useState<SpatialJob | null>(project.scene_job);
    const [preset, setPreset] = useState<'draft' | 'final'>('draft');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const videoInput = useRef<HTMLInputElement>(null);
    const hasVideo = project.uploads.some((upload) => upload.category === 'video' && upload.status === 'complete');
    const activeJobId = isActive(job) ? job!.job_id : null;

    useEffect(() => {
        if (!activeJobId) return;
        let timer = 0;
        let active = true;
        const poll = async () => {
            try {
                const next = await getSpatialJob(activeJobId);
                if (!active) return;
                setJob(next);
                setError('');
            } catch (reason) {
                if (active) setError(message(reason, 'Could not check the training progress.'));
            }
            if (active) timer = window.setTimeout(() => void poll(), 4000);
        };
        timer = window.setTimeout(() => void poll(), 1500);
        return () => { active = false; window.clearTimeout(timer); };
    }, [activeJobId]);

    const run = async (action: () => Promise<void>, fallback: string) => {
        setBusy(true);
        setError('');
        try { await action(); }
        catch (reason) { setError(message(reason, fallback)); }
        finally { setBusy(false); }
    };
    const start = () => run(async () => setJob(await submitSceneTraining(project.project_id, preset)), 'Could not start training.');
    const cancel = () => run(async () => { if (job) setJob(await cancelSpatialJob(job.job_id)); }, 'Could not cancel training.');
    const uploadVideo = (file: File | undefined) => {
        if (file) void run(async () => { await addVideo(project.project_id, file); onVideoAdded(); }, 'Could not add this video.');
    };

    const stopping = Boolean(activeJobId && job?.cancel_requested);
    const percent = job?.progress?.percent ?? 0;
    return <section className="ns-library-status-card ns-scene-training" aria-live="polite">
        <strong>Walkable 3D scene</strong>
        {!hasVideo && <>
            <p>Add a slow walk-through video of the room to turn it into a 3D scene you can walk around in.</p>
            <input ref={videoInput} type="file" accept="video/mp4,video/quicktime,video/webm" hidden onChange={(event) => { uploadVideo(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
            <button type="button" className="ns-secondary-button" disabled={busy} onClick={() => videoInput.current?.click()}>{busy ? 'Uploading…' : 'Add video'}</button>
        </>}
        {job?.status === 'completed' && <>
            <p>{job.result?.output?.message}{job.result?.output?.walkable === false ? ' No floor was found, so you can fly around but not walk.' : ''}</p>
            <a className="ns-primary-button" href={`?scene=job-${job.job_id}`}>Open 3D scene</a>
        </>}
        {activeJobId && <>
            <p>{stopping ? 'Stopping…' : job?.status === 'queued' ? 'Waiting for the worker to start.' : job?.progress ? `Step ${job.progress.stage_index} of ${job.progress.stage_count}: ${job.progress.message}` : 'Checking the training tools.'}</p>
            <div className="ns-scene-progress"><progress max={100} value={percent} aria-label="Scene training progress" /><span>{percent}%</span></div>
            <button type="button" className="ns-secondary-button" disabled={busy || stopping} onClick={() => void cancel()}>Cancel</button>
        </>}
        {job?.status === 'failed' && <p className="ns-scene-error">{ERROR_MESSAGES[job.error_code || ''] ?? `Training stopped with an error (${job.error_code || 'unknown'}). See training.log in the job folder on the worker computer.`}</p>}
        {job?.status === 'cancelled' && <p>Training was cancelled.</p>}
        {hasVideo && !activeJobId && <>
            {!job && <p>Your video can be turned into a 3D scene you can walk around in. This can take an hour or more.</p>}
            <div className="ns-scene-start">
                <label>Quality <select value={preset} onChange={(event) => setPreset(event.target.value as 'draft' | 'final')}><option value="draft">Draft (4 GB graphics card)</option><option value="final">Final (16 GB or more)</option></select></label>
                <button type="button" className={job?.status === 'completed' ? 'ns-secondary-button' : 'ns-primary-button'} disabled={busy} onClick={() => void start()}>{job ? 'Train again' : 'Make 3D scene'}</button>
            </div>
        </>}
        {error && <p className="ns-scene-error" role="alert">{error}</p>}
    </section>;
}
