import type { Guidance } from './arMath';
import { formatMetres } from './arMath';
import type { ArPlace } from './places';

/** How fast people walk indoors, for the time left. */
const WALK_M_S = 1.25;

type ManeuverProps = { kind: Guidance['kind']; className?: string };

/**
 * The turn as a single glyph, the way a road navigator shows it.
 *
 * Each path is drawn in the same 24-unit box with the route coming up from the bottom, so the arrows
 * line up with each other as the instruction changes.
 */
export function Maneuver({ kind, className = '' }: ManeuverProps) {
    return (
        <svg className={`ns-ar-maneuver ${className}`} viewBox="0 0 24 24" aria-hidden="true">
            {kind === 'arrived' && <path d="M12 2C8.1 2 5 5.1 5 9c0 5.2 7 13 7 13s7-7.8 7-13c0-3.9-3.1-7-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z" />}
            {kind === 'straight' && <path d="M12 22V5m0 0 5 5m-5-5-5 5" />}
            {kind === 'left' && <path d="M18 22v-9a5 5 0 0 0-5-5H7m0 0 5-5M7 8l5 5" />}
            {kind === 'right' && <path d="M6 22v-9a5 5 0 0 1 5-5h6m0 0-5-5m5 5-5 5" />}
            {kind === 'turn-around' && <path d="M9 22V10a4 4 0 0 1 8 0v6m0 0 4-4m-4 4-4-4" />}
        </svg>
    );
}

type DirectionsProps = {
    guidance: Guidance;
    target: ArPlace;
    /** True while the position is being carried forward with no recent fix to correct it. */
    coasting: boolean;
    onStop: () => void;
};

/** The standing instruction over the camera view: what to do next, and how far is left overall. */
export function Directions({ guidance, target, coasting, onStop }: DirectionsProps) {
    const arrived = guidance.kind === 'arrived';
    const minutes = Math.max(1, Math.round(guidance.metres / WALK_M_S / 60));

    return (
        <section className={`ns-ar-directions ${arrived ? 'is-arrived' : ''}`} aria-label="Directions">
            <div className="ns-ar-step">
                <Maneuver kind={guidance.kind} />
                <div className="ns-ar-step-text">
                    {!arrived && <strong className="ns-ar-step-distance">{formatMetres(guidance.metres)}</strong>}
                    <span className="ns-ar-step-say" role="status">{guidance.text}</span>
                </div>
            </div>
            <footer className="ns-ar-trip">
                <div className="ns-ar-trip-place">
                    <strong>{target.poi.name}</strong>
                    <span>
                        {arrived ? 'You have reached your destination' : `${formatMetres(guidance.metres)} · about ${minutes} min`}
                        {coasting && ' · holding your last position'}
                    </span>
                </div>
                <button type="button" className="ns-ar-stop" onClick={onStop}>
                    {arrived ? 'Done' : 'Stop'}
                </button>
            </footer>
        </section>
    );
}
