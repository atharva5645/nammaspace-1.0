import type { ReactNode } from 'react';

import './walk-controls.css';

type WalkControlsProps = {
    wallsEnabled: boolean;
    onWallsChange: (enabled: boolean) => void;
    pickActive: boolean;
    onPickChange: (active: boolean) => void;
    routeReady: boolean;
    onWalkRoute: () => void;
    message: string;
    /** Opens AR navigation for this scene; null when the scene does not support it. */
    arHref: string | null;
    /** Extra controls shown above the walking buttons. */
    children?: ReactNode;
};

/** Shown for scenes with a walkable map: click-to-walk, guided routes and wall collision. */
export function WalkControls({ wallsEnabled, onWallsChange, pickActive, onPickChange, routeReady, onWalkRoute, message, arHref, children }: WalkControlsProps) {
    return (
        <div className="ns-walk-controls" role="group" aria-label="Walking">
            {children}
            {message && <span className="ns-walk-message" role="status">{message}</span>}
            <div className="ns-walk-buttons">
                {routeReady && <button type="button" className="ns-walk-btn is-primary" onClick={onWalkRoute}>Walk there</button>}
                {arHref && <a className="ns-walk-btn" href={arHref} title="Follow the route in the real space, with the camera of this laptop or a phone">AR navigation</a>}
                <button type="button" className={`ns-walk-btn ${pickActive ? 'active' : ''}`} aria-pressed={pickActive}
                    onClick={() => onPickChange(!pickActive)}>Click to walk</button>
                <button type="button" className={`ns-walk-btn ${wallsEnabled ? 'active' : ''}`} aria-pressed={wallsEnabled}
                    title="Stop at walls and furniture" onClick={() => onWallsChange(!wallsEnabled)}>Walls {wallsEnabled ? 'on' : 'off'}</button>
            </div>
        </div>
    );
}
