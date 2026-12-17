import type { Vec3Tuple } from '../types/scene';

/** One height per square, starting at the map's `origin`. */
type HeightMapFile = { cell: number; cols: number; rows: number; /** Base64 int16, little-endian, 1/100 unit. */ heights: string };
type HeightMap = { cell: number; cols: number; rows: number; heights: Float32Array };

/** File written by pipeline/tools/build_walkable.py. All values are in viewer world space. */
export type WalkableMapFile = {
    version: number;
    origin: [number, number];
    cell: number;
    cols: number;
    rows: number;
    /** Floor height: y = a * x + b * z + c. */
    floor: [number, number, number];
    /** Floor with steps, rows or a stage: height per square, starting at `origin`. Replaces `floor`. */
    levels?: HeightMapFile;
    /** Lowest solid thing overhead: ceiling, beams, hanging lights. */
    ceiling?: HeightMapFile;
    unitsPerMetre: number;
    /** Base64, one bit per cell, row by row (rows along +z), most significant bit first. */
    walkable: string;
    report?: { walkable_m2?: number; warnings?: string[] };
};

export type GridRoute = { points: Vec3Tuple[]; metres: number };

/** Extra cost per step for hugging a wall, so routes run down the middle of open space. */
const WALL_COST = 0.6;
/** Height differences up to this many metres are walked as a ramp; bigger ones are a hard edge. */
const RAMP_M = 0.3;
/** Half the width a person needs. Scans leave small gaps between seats that nobody fits through. */
const BODY_M = 0.22;
/** Extra cost per step where a person does not fit: a last resort, for places that have no other way in. */
const TIGHT_COST = 100;
/** Extra cost of climbing a hard edge, such as the front of a stage, so routes take its steps. */
const EDGE_COST = 3000;

/** How close the eyes may get to the floor and to the ceiling, in metres. The floor gap keeps them above seat height. */
const FLOOR_GAP_M = 0.95;
const CEILING_GAP_M = 0.2;

export class WalkableGrid {
    readonly cell: number;
    readonly cols: number;
    readonly rows: number;
    readonly unitsPerMetre: number;
    readonly areaM2: number;
    readonly warnings: string[];
    /** World x and z of the map's first corner. */
    readonly origin: [number, number];
    private readonly floor: [number, number, number];
    private readonly levels: HeightMap | null;
    private readonly ceiling: HeightMap | null;
    private readonly open: Uint8Array;
    private readonly nearWall: Uint8Array;
    /** Open cells too close to an obstacle for a person. */
    private readonly tight: Uint8Array;
    /** Floor height of each cell, when the floor has levels. */
    private readonly heights: Float32Array | null;

    constructor(file: WalkableMapFile) {
        if (file.version !== 1 || !(file.cell > 0) || !(file.cols > 0) || !(file.rows > 0)) {
            throw new Error('Unsupported walkable map.');
        }
        this.cell = file.cell;
        this.cols = file.cols;
        this.rows = file.rows;
        this.origin = file.origin;
        this.floor = file.floor;
        this.unitsPerMetre = file.unitsPerMetre;
        this.warnings = file.report?.warnings ?? [];

        this.levels = file.levels ? readHeights(file.levels, 'floor') : null;
        this.ceiling = file.ceiling ? readHeights(file.ceiling, 'ceiling') : null;

        const bytes = decodeBase64(file.walkable);
        const count = file.cols * file.rows;
        if (bytes.length !== Math.ceil(count / 8)) throw new Error('The walkable map is incomplete.');
        this.open = new Uint8Array(count);
        let area = 0;
        for (let i = 0; i < count; i++) {
            this.open[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
            area += this.open[i];
        }
        this.areaM2 = area * (this.cell / this.unitsPerMetre) ** 2;
        this.nearWall = new Uint8Array(count);
        for (let row = 0; row < this.rows; row++) for (let col = 0; col < this.cols; col++) {
            for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
                if (!this.isOpen(col + dx, row + dz)) this.nearWall[row * this.cols + col] = 1;
            }
        }
        this.heights = this.levels && Float32Array.from({ length: count }, (_, i) => this.toWorld(i)[1]);
        const body = (BODY_M * this.unitsPerMetre) / this.cell;
        this.tight = Uint8Array.from(this.wallDistance(), (distance, i) => (this.open[i] && distance - 0.5 < body ? 1 : 0));
    }

    /** Distance from each cell to the closest obstacle, in cells. Beyond the map counts as obstacle. */
    private wallDistance(): Float32Array {
        const { cols, rows } = this;
        const distance = new Float32Array(cols * rows);
        const at = (col: number, row: number) => (col < 0 || row < 0 || col >= cols || row >= rows ? 0 : distance[row * cols + col]);
        for (let i = 0; i < distance.length; i++) distance[i] = this.open[i] ? Infinity : 0;
        // One sweep from each corner: towards the last cell, then back
        for (const way of [1, -1]) for (let n = 0; n < distance.length; n++) {
            const i = way === 1 ? n : distance.length - 1 - n;
            const col = i % cols, row = Math.floor(i / cols);
            distance[i] = Math.min(
                distance[i], at(col - way, row) + 1, at(col, row - way) + 1,
                at(col - way, row - way) + Math.SQRT2, at(col + way, row - way) + Math.SQRT2
            );
        }
        return distance;
    }

    /** Extra cost of stepping from one cell to the next one, where a person could not simply walk. */
    private hardship(from: number, to: number): number {
        if (from === to) return 0;
        const climb = this.heights ? Math.abs(this.heights[to] - this.heights[from]) : 0;
        return TIGHT_COST * this.tight[to] + (climb > RAMP_M * this.unitsPerMetre ? EDGE_COST : 0);
    }

    private lineHardship(from: Vec3Tuple, to: Vec3Tuple): number {
        const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[2] - from[2]) / (this.cell * 0.25)));
        let total = 0, last = -1;
        for (let i = 0; i <= steps; i++) {
            const [col, row] = this.toCell(from[0] + ((to[0] - from[0]) * i) / steps, from[2] + ((to[2] - from[2]) * i) / steps);
            const index = row * this.cols + col;
            if (last >= 0) total += this.hardship(last, index);
            last = index;
        }
        return total;
    }

    private isOpen(col: number, row: number): boolean {
        return col >= 0 && row >= 0 && col < this.cols && row < this.rows && this.open[row * this.cols + col] === 1;
    }

    private toCell(x: number, z: number): [number, number] {
        return [Math.floor((x - this.origin[0]) / this.cell), Math.floor((z - this.origin[1]) / this.cell)];
    }

    private toWorld(index: number): Vec3Tuple {
        const x = this.origin[0] + ((index % this.cols) + 0.5) * this.cell;
        const z = this.origin[1] + (Math.floor(index / this.cols) + 0.5) * this.cell;
        return [x, this.floorY(x, z), z];
    }

    get hasLevels(): boolean {
        return this.levels !== null;
    }

    floorY(x: number, z: number): number {
        if (this.levels) {
            const { cell, cols, rows, heights } = this.levels;
            const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
            const col = clamp((x - this.origin[0]) / cell - 0.5, cols - 1), row = clamp((z - this.origin[1]) / cell - 0.5, rows - 1);
            const c0 = Math.floor(col), r0 = Math.floor(row);
            const c1 = Math.min(cols - 1, c0 + 1), r1 = Math.min(rows - 1, r0 + 1);
            const around = [heights[r0 * cols + c0], heights[r0 * cols + c1], heights[r1 * cols + c0], heights[r1 * cols + c1]];
            if (Math.max(...around) - Math.min(...around) > RAMP_M * this.unitsPerMetre) {
                return heights[Math.round(row) * cols + Math.round(col)];
            }
            const tx = col - c0, tz = row - r0;
            return (around[0] * (1 - tx) + around[1] * tx) * (1 - tz) + (around[2] * (1 - tx) + around[3] * tx) * tz;
        }
        return this.floor[0] * x + this.floor[1] * z + this.floor[2];
    }

    /** Lowest and highest eye position at a spot, so nobody sinks below the floor or rises into the ceiling. */
    eyeRange(x: number, z: number): [number, number] {
        const lowest = this.floorY(x, z) + FLOOR_GAP_M * this.unitsPerMetre;
        if (!this.ceiling) return [lowest, Infinity];
        const { cell, cols, rows, heights } = this.ceiling;
        const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
        const col = clamp((x - this.origin[0]) / cell - 0.5, cols - 1), row = clamp((z - this.origin[1]) / cell - 0.5, rows - 1);
        const c0 = Math.floor(col), r0 = Math.floor(row);
        const c1 = Math.min(cols - 1, c0 + 1), r1 = Math.min(rows - 1, r0 + 1);
        const tx = col - c0, tz = row - r0;
        const overhead = (heights[r0 * cols + c0] * (1 - tx) + heights[r0 * cols + c1] * tx) * (1 - tz) +
            (heights[r1 * cols + c0] * (1 - tx) + heights[r1 * cols + c1] * tx) * tz;
        return [lowest, Math.max(lowest, overhead - CEILING_GAP_M * this.unitsPerMetre)];
    }

    isWalkable(x: number, z: number): boolean {
        return this.isOpen(...this.toCell(x, z));
    }

    /**
     * Wall collision for one movement step: go there, else slide along x or z, else stay.
     * Someone already outside the walkable area (flying, or placed there) moves freely,
     * so nobody gets trapped.
     */
    slide(fromX: number, fromZ: number, toX: number, toZ: number): [number, number] {
        if (!this.isWalkable(fromX, fromZ) || this.isLineOpen(fromX, fromZ, toX, toZ)) return [toX, toZ];
        if (this.isLineOpen(fromX, fromZ, toX, fromZ)) return [toX, fromZ];
        if (this.isLineOpen(fromX, fromZ, fromX, toZ)) return [fromX, toZ];
        return [fromX, fromZ];
    }

    /** True when a straight walk crosses only walkable cells. */
    isLineOpen(x0: number, z0: number, x1: number, z1: number): boolean {
        const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (this.cell * 0.25)));
        for (let i = 0; i <= steps; i++) {
            if (!this.isWalkable(x0 + ((x1 - x0) * i) / steps, z0 + ((z1 - z0) * i) / steps)) return false;
        }
        return true;
    }

    /** Where a view ray meets the floor, or null when it points above the horizon. */
    floorHit(origin: Vec3Tuple, direction: Vec3Tuple): Vec3Tuple | null {
        if (this.levels) {
            // Walk along the ray until it dips below the floor, as each level has its own height
            const step = this.levels.cell / 4;
            const reach = Math.hypot(this.cols, this.rows) * this.cell;
            for (let t = 0; t <= reach; t += step) {
                const x = origin[0] + direction[0] * t, z = origin[2] + direction[2] * t;
                const floor = this.floorY(x, z);
                if (origin[1] + direction[1] * t <= floor) return t > 0 ? [x, floor, z] : null;
            }
            return null;
        }
        const drop = direction[1] - this.floor[0] * direction[0] - this.floor[1] * direction[2];
        const height = origin[1] - this.floorY(origin[0], origin[2]);
        if (drop >= -1e-6 || height <= 0) return null;
        const t = -height / drop;
        return [origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t];
    }

    private nearestOpen(x: number, z: number, maxMetres: number): number | null {
        const [col, row] = this.toCell(x, z);
        if (this.isOpen(col, row)) return row * this.cols + col;
        const reach = (maxMetres * this.unitsPerMetre) / this.cell;
        let best: number | null = null, bestDistance = reach;
        for (let i = 0; i < this.open.length; i++) {
            if (!this.open[i]) continue;
            const distance = Math.hypot((i % this.cols) - col, Math.floor(i / this.cols) - row);
            if (distance <= bestDistance) { best = i; bestDistance = distance; }
        }
        return best;
    }

    /** The walkable floor spot closest to a place, or null when none is within `reachMetres`. */
    standingPoint(place: Vec3Tuple, reachMetres = 2): Vec3Tuple | null {
        const index = this.nearestOpen(place[0], place[2], reachMetres);
        return index === null ? null : this.toWorld(index);
    }

    /**
     * Shortest comfortable path (A*). Targets on furniture or walls lead to the closest
     * walkable spot within `reachMetres`. Returns null when there is no such spot or path.
     */
    route(from: Vec3Tuple, to: Vec3Tuple, reachMetres = 2): GridRoute | null {
        const start = this.nearestOpen(from[0], from[2], Infinity);
        const goal = this.nearestOpen(to[0], to[2], reachMetres);
        if (start === null || goal === null) return null;
        const { cols, rows } = this;
        const goalCol = goal % cols, goalRow = Math.floor(goal / cols);
        const estimate = (index: number) => {
            const dx = Math.abs((index % cols) - goalCol), dz = Math.abs(Math.floor(index / cols) - goalRow);
            return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
        };
        const cost = new Float64Array(cols * rows).fill(Infinity);
        const parent = new Int32Array(cols * rows).fill(-1);
        const done = new Uint8Array(cols * rows);
        const heap = new MinHeap();
        cost[start] = 0;
        heap.push(start, estimate(start));
        while (heap.size) {
            const current = heap.pop();
            if (current === goal) break;
            if (done[current]) continue;
            done[current] = 1;
            const col = current % cols, row = Math.floor(current / cols);
            for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
                if ((!dx && !dz) || !this.isOpen(col + dx, row + dz)) continue;
                // No cutting across the corner of an obstacle
                if (dx && dz && (!this.isOpen(col + dx, row) || !this.isOpen(col, row + dz))) continue;
                const next = (row + dz) * cols + col + dx;
                const step = (dx && dz ? Math.SQRT2 : 1) * (1 + WALL_COST * this.nearWall[next]) + this.hardship(current, next);
                if (cost[current] + step < cost[next]) {
                    cost[next] = cost[current] + step;
                    parent[next] = current;
                    heap.push(next, cost[next] + estimate(next));
                }
            }
        }
        if (cost[goal] === Infinity) return null;
        const cells = [goal];
        while (cells[0] !== start) cells.unshift(parent[cells[0]]);
        const points = this.straighten(cells);
        let length = 0;
        for (let i = 1; i < points.length; i++) {
            length += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]);
        }
        return { points, metres: length / this.unitsPerMetre };
    }

    /** Drop the staircase corners a grid path has wherever a straight walk is possible and no harder. */
    private straighten(cells: number[]): Vec3Tuple[] {
        const points = cells.map((index) => this.toWorld(index));
        const hardship = [0];
        for (let i = 1; i < cells.length; i++) hardship.push(hardship[i - 1] + this.hardship(cells[i - 1], cells[i]));
        const result = [points[0]];
        let anchor = 0;
        while (anchor < points.length - 1) {
            let next = anchor + 1;
            while (next + 1 < points.length &&
                this.isLineOpen(points[anchor][0], points[anchor][2], points[next + 1][0], points[next + 1][2]) &&
                this.lineHardship(points[anchor], points[next + 1]) <= hardship[next + 1] - hardship[anchor]) next++;
            result.push(points[next]);
            anchor = next;
        }
        return result;
    }
}

function readHeights({ cell, cols, rows, heights }: HeightMapFile, name: string): HeightMap {
    const raw = decodeBase64(heights);
    if (!(cell > 0) || !(cols > 0) || !(rows > 0) || raw.length < cols * rows * 2) {
        throw new Error(`The ${name} heights are incomplete.`);
    }
    const view = new DataView(raw.buffer);
    return { cell, cols, rows, heights: Float32Array.from({ length: cols * rows }, (_, i) => view.getInt16(i * 2, true) / 100) };
}

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

class MinHeap {
    private readonly items: number[] = [];
    private readonly keys: number[] = [];

    get size() { return this.items.length; }

    push(item: number, key: number) {
        let i = this.items.length;
        this.items.push(item);
        this.keys.push(key);
        while (i > 0) {
            const up = (i - 1) >> 1;
            if (this.keys[up] <= this.keys[i]) break;
            this.swap(i, up);
            i = up;
        }
    }

    pop(): number {
        const top = this.items[0];
        this.swap(0, this.items.length - 1);
        this.items.pop();
        this.keys.pop();
        for (let i = 0; ;) {
            const left = 2 * i + 1, right = left + 1;
            let least = i;
            if (left < this.keys.length && this.keys[left] < this.keys[least]) least = left;
            if (right < this.keys.length && this.keys[right] < this.keys[least]) least = right;
            if (least === i) return top;
            this.swap(i, least);
            i = least;
        }
    }

    private swap(a: number, b: number) {
        [this.items[a], this.items[b]] = [this.items[b], this.items[a]];
        [this.keys[a], this.keys[b]] = [this.keys[b], this.keys[a]];
    }
}

export async function loadWalkableGrid(url: string, signal?: AbortSignal): Promise<WalkableGrid> {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Could not load the walkable map (${response.status}).`);
    return new WalkableGrid(await response.json() as WalkableMapFile);
}
