import type { FloorMapPosition, RouteNavigationConfig, Vec3Tuple } from '../types/scene';

type GridPoint = { x: number; y: number };
export type RoutePlan = { floorPoints: FloorMapPosition[]; worldPoints: Vec3Tuple[] };
export type RoutePlanResult = { plan: RoutePlan | null; reason: string | null };

/** Coordinate conversion used by the Playroom map, overlays, and A* planner. */
export function floorMapToWorld(config: RouteNavigationConfig, point: FloorMapPosition): Vec3Tuple | null {
    const map = config.map;
    if (!map) return null;
    const x = point[0] * map.width;
    const y = point[1] * map.height;
    return [
        map.origin[0] + map.xAxis[0] * x + map.yAxis[0] * y,
        map.origin[1] + map.xAxis[1] * x + map.yAxis[1] * y,
        map.origin[2] + map.xAxis[2] * x + map.yAxis[2] * y
    ];
}

export function worldToFloorMap(config: RouteNavigationConfig, world: Vec3Tuple): FloorMapPosition | null {
    const map = config.map;
    if (!map) return null;
    const dx = world[0] - map.origin[0], dy = world[1] - map.origin[1], dz = world[2] - map.origin[2];
    const u = (dx * map.xAxis[0] + dy * map.xAxis[1] + dz * map.xAxis[2]) / map.width;
    const v = (dx * map.yAxis[0] + dy * map.yAxis[1] + dz * map.yAxis[2]) / map.height;
    return [u, v];
}

const insidePolygon = (point: FloorMapPosition, polygon: FloorMapPosition[]) => {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
};

const isWalkable = (config: RouteNavigationConfig, point: FloorMapPosition) =>
    point[0] >= 0 && point[0] <= 1 && point[1] >= 0 && point[1] <= 1 &&
    config.walkableAreas.some((area) => insidePolygon(point, area.points)) &&
    !config.obstacles.some((obstacle) => insidePolygon(point, obstacle.points));

const key = ({ x, y }: GridPoint) => `${x}:${y}`;
const distance = (a: GridPoint, b: GridPoint) => Math.hypot(a.x - b.x, a.y - b.y);

function nearestWalkable(config: RouteNavigationConfig, point: FloorMapPosition): GridPoint | null {
    const resolution = config.gridResolution;
    let closest: GridPoint | null = null;
    let closestDistance = Infinity;
    for (let y = 0; y < resolution; y++) for (let x = 0; x < resolution; x++) {
        const candidate: FloorMapPosition = [(x + 0.5) / resolution, (y + 0.5) / resolution];
        if (!isWalkable(config, candidate)) continue;
        const d = Math.hypot(candidate[0] - point[0], candidate[1] - point[1]);
        if (d < closestDistance) { closest = { x, y }; closestDistance = d; }
    }
    return closest;
}

/** A* route over explicitly walkable map cells; obstacles are never treated as passable. */
export function planRoute(config: RouteNavigationConfig, startWorld: Vec3Tuple, destination: FloorMapPosition): RoutePlanResult {
    if (!config.enabled || !config.map || !config.walkableAreas.length) return { plan: null, reason: 'Playroom navigation is awaiting measured map data.' };
    const startMap = worldToFloorMap(config, startWorld);
    if (!startMap) return { plan: null, reason: 'The Playroom floor mapping is incomplete.' };
    const start = nearestWalkable(config, startMap), goal = nearestWalkable(config, destination);
    if (!start || !goal) return { plan: null, reason: 'Start or destination is outside configured walkable space.' };

    const open = [start], cameFrom = new Map<string, GridPoint>(), gScore = new Map<string, number>([[key(start), 0]]);
    const closed = new Set<string>();
    const steps = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
    while (open.length) {
        open.sort((a, b) => (gScore.get(key(a)) ?? Infinity) + distance(a, goal) - ((gScore.get(key(b)) ?? Infinity) + distance(b, goal)));
        const current = open.shift()!;
        if (current.x === goal.x && current.y === goal.y) {
            const nodes = [current];
            while (cameFrom.has(key(nodes[0]))) nodes.unshift(cameFrom.get(key(nodes[0]))!);
            const floorPoints = nodes.map((node): FloorMapPosition => [(node.x + 0.5) / config.gridResolution, (node.y + 0.5) / config.gridResolution]);
            const worldPoints = floorPoints.map((point) => floorMapToWorld(config, point)).filter((point): point is Vec3Tuple => Boolean(point));
            return { plan: { floorPoints, worldPoints }, reason: null };
        }
        closed.add(key(current));
        for (const [dx, dy] of steps) {
            const next = { x: current.x + dx, y: current.y + dy };
            if (next.x < 0 || next.y < 0 || next.x >= config.gridResolution || next.y >= config.gridResolution || closed.has(key(next))) continue;
            if (!isWalkable(config, [(next.x + 0.5) / config.gridResolution, (next.y + 0.5) / config.gridResolution])) continue;
            // A diagonal may not squeeze through the corner of a wall or furniture cell.
            if (dx !== 0 && dy !== 0) {
                const sideA: FloorMapPosition = [(current.x + dx + 0.5) / config.gridResolution, (current.y + 0.5) / config.gridResolution];
                const sideB: FloorMapPosition = [(current.x + 0.5) / config.gridResolution, (current.y + dy + 0.5) / config.gridResolution];
                if (!isWalkable(config, sideA) || !isWalkable(config, sideB)) continue;
            }
            const tentative = (gScore.get(key(current)) ?? Infinity) + Math.hypot(dx, dy);
            if (tentative < (gScore.get(key(next)) ?? Infinity)) {
                cameFrom.set(key(next), current); gScore.set(key(next), tentative);
                if (!open.some((entry) => entry.x === next.x && entry.y === next.y)) open.push(next);
            }
        }
    }
    return { plan: null, reason: 'No route exists through the configured walkable areas.' };
}
