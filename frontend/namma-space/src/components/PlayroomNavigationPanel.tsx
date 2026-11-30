import type { RouteNavigationConfig, VenuePoi } from '../types/scene';

type PlayroomNavigationPanelProps = {
    config: RouteNavigationConfig;
    selectedPoi: VenuePoi | null;
    routeActive: boolean;
    status: string | null;
    debugVisible: boolean;
    onToggleDebug: () => void;
    onStop: () => void;
};

export function PlayroomNavigationPanel({ config, selectedPoi, routeActive, status, debugVisible, onToggleDebug, onStop }: PlayroomNavigationPanelProps) {
    const configured = Boolean(config.map && config.walkableAreas.length);
    return (
        <aside className="ns-playroom-navigation" aria-label="Playroom navigation" onPointerDown={(event) => event.stopPropagation()}>
            <div className="ns-playroom-nav-heading"><span>Playroom desktop navigation</span><i>{config.enabled ? 'Ready' : 'Setup required'}</i></div>
            {routeActive ? (
                <>
                    <p>Guiding to <strong>{selectedPoi?.name}</strong>. Free-roam controls remain active.</p>
                    <button type="button" className="ns-playroom-nav-stop" onClick={onStop}>Stop navigation</button>
                </>
            ) : (
                <p>{status || (config.enabled ? 'Select a verified Playroom POI to plan a route.' : 'Navigation is disabled until measured map data is entered.')}</p>
            )}
            <button type="button" className="ns-playroom-nav-debug" onClick={onToggleDebug} disabled={!configured} aria-pressed={debugVisible}>
                {debugVisible ? 'Hide map debug' : 'Show map debug'}
            </button>
            <small>Configure <code>src/config/playroomNavigation.ts</code>; scene bounds are not used as walkable space.</small>
        </aside>
    );
}
