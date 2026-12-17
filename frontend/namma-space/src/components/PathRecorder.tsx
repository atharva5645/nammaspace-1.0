import { useCallback, useEffect, useRef, useState } from 'react';

import type { Vec3Tuple } from '../types/scene';

type PathRecorderProps = {
    /** Scene units per metre. */
    unit: number;
    /** Floor point below the camera. */
    toFloor: (eye: Vec3Tuple) => Vec3Tuple;
    onSave: (name: string, position: Vec3Tuple, points: Vec3Tuple[]) => void;
    /** Name of the selected place's recorded path, if it has one. */
    selectedPath: string | null;
    onDelete: () => void;
};

const askCamera = (onPosition: (position: Vec3Tuple) => void) =>
    window.dispatchEvent(new CustomEvent('nammaspace:camera-position-request', { detail: { onPosition } }));

/** Records the way the visitor walks; the spot where they stop gets a name and can be searched. */
export function PathRecorder({ unit, toFloor, onSave, selectedPath, onDelete }: PathRecorderProps) {
    const [stage, setStage] = useState<'idle' | 'recording' | 'naming'>('idle');
    const [metres, setMetres] = useState(0);
    const [name, setName] = useState('');
    const [note, setNote] = useState('');
    const points = useRef<Vec3Tuple[]>([]);
    const eye = useRef<Vec3Tuple>([0, 0, 0]);
    const walked = useRef(0);

    const sample = useCallback((minimum: number) => askCamera((position) => {
        eye.current = [...position];
        const last = points.current[points.current.length - 1];
        const step = last ? Math.hypot(position[0] - last[0], position[2] - last[2]) : 0;
        if (last && step <= minimum) return;
        points.current.push(toFloor(position));
        walked.current += step;
        setMetres(walked.current / unit);
    }), [toFloor, unit]);

    const stop = useCallback(() => {
        sample(0.02 * unit);
        if (document.pointerLockElement) document.exitPointerLock();
        if (walked.current < 0.5 * unit) {
            setStage('idle');
            setNote('Walk a little before you stop. Nothing was saved.');
            return;
        }
        setStage('naming');
    }, [sample, unit]);

    useEffect(() => {
        if (stage !== 'recording') return;
        const timer = window.setInterval(() => sample(0.25 * unit), 100);
        // While looking around with the mouse there is no pointer to press the button with
        const onKey = (event: KeyboardEvent) => {
            if (event.code === 'KeyR' && !event.ctrlKey && !event.metaKey && !(event.target instanceof HTMLInputElement)) {
                event.preventDefault();
                stop();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => { window.clearInterval(timer); window.removeEventListener('keydown', onKey); };
    }, [sample, stage, stop, unit]);

    const start = () => {
        points.current = [];
        walked.current = 0;
        setMetres(0);
        setName('');
        setNote('');
        sample(0);
        setStage('recording');
    };

    if (stage === 'naming') return (
        // The handler only keeps typed letters from also moving the camera
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <form className="ns-walk-buttons" onKeyDown={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) return;
            onSave(name.trim(), eye.current, points.current);
            setStage('idle');
            setNote(`Saved. Search “${name.trim()}” to get this path.`);
        }}>
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <input className="ns-path-name" autoFocus value={name} maxLength={60} placeholder="Name this place"
                aria-label="Name this place" onChange={(event) => setName(event.target.value)} />
            <button type="submit" className="ns-walk-btn is-primary" disabled={!name.trim()}>Save path</button>
            <button type="button" className="ns-walk-btn" onClick={() => setStage('idle')}>Discard</button>
        </form>
    );
    return <>
        {note && stage === 'idle' && <span className="ns-walk-message" role="status">{note}</span>}
        <div className="ns-walk-buttons">
            {stage === 'recording'
                ? <button type="button" className="ns-walk-btn ns-path-recording" onClick={stop}>Stop recording (R) · {metres.toFixed(1)} m</button>
                : <button type="button" className="ns-walk-btn" onClick={start}>Record favoured path</button>}
            {stage === 'idle' && selectedPath && <button type="button" className="ns-walk-btn" onClick={() => { setNote(''); onDelete(); }}>Delete path to {selectedPath}</button>}
        </div>
    </>;
}
