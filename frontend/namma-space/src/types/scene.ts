export type Vec3Tuple = [number, number, number];

export type SceneTransform = {
    position: Vec3Tuple;
    rotation: Vec3Tuple;
    scale: Vec3Tuple;
};

export type CameraConfig = {
    position: Vec3Tuple;
    fov: number;
    clearColor?: string;
    rotation?: Vec3Tuple;
    lookAt?: Vec3Tuple;
};

export type SceneBounds = {
    min: Vec3Tuple;
    max: Vec3Tuple;
};

export type Waypoint = {
    id: string;
    name: string;
    position: Vec3Tuple;
    rotation?: Vec3Tuple;
    description?: string;
};

export type NavigationConfig = {
    mode: 'first-person' | 'camera-rail';
    eyeHeight: number;
    movementSpeed: number;
    fastMovementSpeed: number;
    lookSensitivity: number;
    pitchRange: [number, number];
    boundaryMargin: number;
    lookSmoothing?: number; // How fast the view follows the mouse (per second); higher = snappier
    railUrl?: string; // URL to camera rail JSON when mode === 'camera-rail'
};

export type SceneMetadata = {
    splatFormat?: string;
    gaussianCount?: number;
    coordinateConvention?: string;
    captureSource?: string;
    createdAt?: string;
    [key: string]: unknown;
};

export type FloorMapPosition = [number, number];

export type PoiViewpoint = {
    /** Camera position in this venue's viewer/world coordinate system. */
    position: Vec3Tuple;
    /** Point the camera should face after moving to the POI. */
    lookAt: Vec3Tuple;
};

/** A venue-specific point of interest. Coordinates are never shared between scenes. */
export type VenuePoi = {
    id: string;
    name: string;
    category: string;
    description?: string;
    /** Extra words that find this place in search, in any language. */
    keywords?: string[];
    /** Picture of the place, shown when it is selected. */
    photo?: string;
    /** World coordinate in this scene's viewer space; null until measured. */
    viewerPosition: Vec3Tuple | null;
    /** Normalized floor-map coordinate ([0, 0] top-left, [1, 1] bottom-right). */
    floorMapPosition: FloorMapPosition | null;
    /** A measured nearby camera pose; required before navigating to a POI. */
    viewpoint: PoiViewpoint | null;
    /** Distinguishes unplaced entries, browser-local draft positions, and checked locations. */
    coordinateStatus: 'placeholder' | 'draft' | 'verified';
    /** Browser-local draft outline, ordered around this POI; never a verified object bound. */
    draftOutline?: Vec3Tuple[];
    /** How far from its position this place still counts as reached, in scene units. */
    radius?: number;
};

export type NavigationPolygon = {
    id: string;
    /** Normalized points in the configured floor-map space. */
    points: FloorMapPosition[];
};

export type FloorMapTransform = {
    /** Measured PlayCanvas world point for floor-map [0, 0]. */
    origin: Vec3Tuple;
    /** Unit vector on the physical floor for increasing floor-map X. */
    xAxis: Vec3Tuple;
    /** Unit vector on the physical floor for increasing floor-map Y. */
    yAxis: Vec3Tuple;
    /** Measured physical floor-map span along xAxis and yAxis, in viewer units. */
    width: number;
    height: number;
};

export type RouteNavigationConfig = {
    /** Stays false until every map, walkable area, obstacle, and POI value is measured. */
    enabled: boolean;
    map: FloorMapTransform | null;
    walkableAreas: NavigationPolygon[];
    obstacles: NavigationPolygon[];
    gridResolution: number;
};

export type SceneConfig = {
    id: string;
    name: string;
    asset: string;
    lodAsset?: string;
    useLod?: boolean;
    splatBudget?: number;
    splatBudgetMode?: 'limit' | 'target';
    transform: SceneTransform;
    camera: CameraConfig;
    navigation: NavigationConfig;
    bounds: SceneBounds;
    waypoints: Waypoint[];
    metadata: SceneMetadata;
    pois?: VenuePoi[];
    routeNavigation?: RouteNavigationConfig;
    /** walkable.json from pipeline/tools/build_walkable.py; enables collision, click-to-walk and routes. */
    walkableMap?: string;
    navGridUrl?: string;
    defaultFloorY?: number;
};
