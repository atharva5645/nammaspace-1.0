import { lazy, Suspense, useEffect, useState } from 'react';

import { loadRuntimeScenes } from './config/runtimeScenes';
import { ProjectIntake } from './workbench/ProjectIntake';

const ExistingViewer = lazy(() => import('./App'));
const ArNavigation = lazy(() => import('./ar/ArNavigation'));

/** New project intake is the default product journey; the current viewer remains available. */
export default function WorkbenchApp() {
    const [showAr, setShowAr] = useState(() => new URLSearchParams(window.location.search).get('view') === 'ar');
    const [showDemo, setShowDemo] = useState(() => {
        const params = new URLSearchParams(window.location.search);
        return params.has('scene') || params.get('view') === 'demo';
    });

    // Scenes made by the pipeline or from an upload must be in the catalog before the viewer mounts
    const [scenesReady, setScenesReady] = useState(false);
    const [sceneError, setSceneError] = useState('');
    useEffect(() => {
        if (!(showDemo || showAr) || scenesReady) return;
        let active = true;
        loadRuntimeScenes(new URLSearchParams(window.location.search).get('scene'))
            .then(() => { if (active) setScenesReady(true); })
            .catch((reason) => { if (active) setSceneError(reason instanceof Error ? reason.message : 'Could not open this scene.'); });
        return () => { active = false; };
    }, [showDemo, showAr, scenesReady]);

    const openDemo = () => {
        const url = new URL(window.location.href);
        url.searchParams.set('view', 'demo');
        url.searchParams.set('scene', 'sac-auditorium');
        window.history.pushState({}, '', url.toString());
        setShowDemo(true);
    };

    const backToWorkbench = () => {
        const url = new URL(window.location.href);
        url.search = '';
        window.history.pushState({}, '', url.toString());
        setSceneError('');
        setShowDemo(false);
        setShowAr(false);
    };

    if ((showDemo || showAr) && sceneError) return <div className="ns-app-loading" role="alert"><p>{sceneError}</p><button type="button" onClick={backToWorkbench}>Back to workspace</button></div>;
    if ((showDemo || showAr) && !scenesReady) return <div className="ns-app-loading">Opening scene…</div>;
    if (showAr) return <Suspense fallback={<div className="ns-app-loading">Opening AR navigation…</div>}><ArNavigation /></Suspense>;
    if (showDemo) return <Suspense fallback={<div className="ns-app-loading">Opening demo scene…</div>}><ExistingViewer onBackToWorkbench={backToWorkbench} /></Suspense>;
    return <ProjectIntake onOpenDemo={openDemo} />;
}
