import { sacAuditoriumSceneConfig, supermarketSceneConfig, playroomSceneConfig, defaultSceneConfig } from './sceneConfig';
import type { SceneConfig } from '../types/scene';
import { poisBySceneId } from './poiCatalog';
import { playroomNavigation } from './playroomNavigation';

const withVenuePois = (scene: SceneConfig): SceneConfig => ({
    ...scene,
    pois: poisBySceneId[scene.id] ?? scene.pois ?? []
});

export const publicDefaultScene: SceneConfig = withVenuePois(sacAuditoriumSceneConfig);

export const availableScenes: SceneConfig[] = [
    publicDefaultScene,
    withVenuePois(supermarketSceneConfig),
    { ...withVenuePois(playroomSceneConfig), routeNavigation: playroomNavigation },
    withVenuePois(defaultSceneConfig)
];

export const scenesById: Record<string, SceneConfig> = Object.fromEntries(
    availableScenes.map((scene) => [scene.id, scene])
);
export const sceneOptions = availableScenes.map((scene) => ({ id: scene.id, name: scene.name }));

/** Adds a scene found at runtime. Built-in scenes keep their id. Call before the viewer mounts. */
export function registerScene(scene: SceneConfig) {
    if (Object.hasOwn(scenesById, scene.id)) return;
    const withPois = withVenuePois(scene);
    availableScenes.push(withPois);
    scenesById[scene.id] = withPois;
    sceneOptions.push({ id: scene.id, name: scene.name });
}
