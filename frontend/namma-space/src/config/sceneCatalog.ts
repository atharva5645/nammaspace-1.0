import { sacAuditoriumSceneConfig, rebuiltAuditoriumSceneConfig, supermarketSceneConfig, playroomSceneConfig, defaultSceneConfig } from './sceneConfig';
import type { SceneConfig } from '../types/scene';
import { poisBySceneId } from './poiCatalog';
import { playroomNavigation } from './playroomNavigation';

const withVenuePois = (scene: SceneConfig): SceneConfig => ({
    ...scene,
    pois: poisBySceneId[scene.id] ?? []
});

export const publicDefaultScene: SceneConfig = withVenuePois(sacAuditoriumSceneConfig);

export const availableScenes: SceneConfig[] = [
    publicDefaultScene,
    withVenuePois(rebuiltAuditoriumSceneConfig),
    withVenuePois(supermarketSceneConfig),
    { ...withVenuePois(playroomSceneConfig), routeNavigation: playroomNavigation },
    withVenuePois(defaultSceneConfig)
];

export const scenesById: Record<string, SceneConfig> = Object.fromEntries(
    availableScenes.map((scene) => [scene.id, scene])
);
export const sceneOptions = availableScenes.map((scene) => ({ id: scene.id, name: scene.name }));
