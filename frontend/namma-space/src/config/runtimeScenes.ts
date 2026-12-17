import type { SceneConfig } from '../types/scene';

import { registerScene } from './sceneCatalog';

const PUBLISHED_LIST = '/scenes/published.json';
const SCENE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UPLOADED_SCENE = /^job-([0-9a-f-]{36})$/;

/** Fetches JSON, or returns null when the file is missing (dev servers answer with the HTML page instead). */
async function fetchJson(url: string): Promise<unknown> {
    const response = await fetch(url);
    if (!response.ok || !response.headers.get('content-type')?.includes('json')) return null;
    return response.json();
}

function isSceneConfig(value: unknown): value is SceneConfig {
    const scene = value as Partial<SceneConfig> | null;
    return Boolean(scene && typeof scene.id === 'string' && typeof scene.name === 'string' && typeof scene.asset === 'string' &&
        scene.transform && scene.camera && scene.navigation && scene.bounds && Array.isArray(scene.waypoints));
}

/** Loads a scene.json written by pipeline/video_to_scene.py; paths inside it are relative to the file. */
export async function fetchSceneConfig(url: string): Promise<SceneConfig> {
    const absolute = new URL(url, window.location.href).href;
    const scene = await fetchJson(absolute);
    if (!isSceneConfig(scene)) throw new Error('The files of this 3D scene are missing or damaged.');
    const resolve = (path: string) => new URL(path, absolute).href;
    return {
        ...scene,
        asset: resolve(scene.asset),
        ...(scene.lodAsset && { lodAsset: resolve(scene.lodAsset) }),
        ...(scene.walkableMap && { walkableMap: resolve(scene.walkableMap) })
    };
}

async function loadPublishedScenes() {
    const ids = await fetchJson(PUBLISHED_LIST).catch(() => null);
    if (!Array.isArray(ids)) return;
    const valid = ids.filter((id): id is string => typeof id === 'string' && SCENE_ID.test(id));
    const scenes = await Promise.allSettled(valid.map((id) => fetchSceneConfig(`/scenes/${id}/scene.json`)));
    scenes.forEach((result, index) => {
        if (result.status === 'fulfilled') registerScene({ ...result.value, id: valid[index] });
        else console.warn(`Published scene "${valid[index]}" could not be loaded:`, result.reason);
    });
}

/** Adds every published scene, plus the uploaded scene named in the address, to the viewer's catalog. */
export async function loadRuntimeScenes(requestedId: string | null) {
    const jobId = requestedId?.match(UPLOADED_SCENE)?.[1];
    const uploaded = jobId
        ? import('../services/intakeApi').then(({ getUploadedScene }) => getUploadedScene(jobId))
        : null;
    const [scene] = await Promise.all([uploaded, loadPublishedScenes()]);
    if (scene) registerScene(scene);
}
