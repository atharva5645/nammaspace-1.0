import type { Vec3Tuple, VenuePoi } from '../types/scene';

const SQRT2 = Math.SQRT2;
const STEP_BLEND = 0.3;

export type NavGridHeights = {
    cols: number;
    rows: number;
    cell: number;
    ox: number;
    oz: number;
    data: Float64Array;
};

export type NavGrid = {
    cols: number;
    rows: number;
    cell: number;
    ox: number;
    oz: number;
    walk: Uint8Array;
    clear: Float32Array;
    heights: NavGridHeights | null;
};

export type NavGridJson = {
    version: number;
    cell: number;
    origin: [number, number];
    cols: number;
    rows: number;
    floorY?: number;
    encoding: string;
    data: string;
    heights?: {
        cell: number;
        cols: number;
        rows: number;
        encoding: string;
        data: string;
    };
};

export type GridRouteResult = {
    points2D: [number, number][];
    worldPoints: Vec3Tuple[];
    length: number;
    reached: boolean;
};

function base64Bytes(text: string): Uint8Array {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
}

function decodeHeights(h: NavGridJson['heights'], origin: [number, number]): NavGridHeights | null {
    if (!h || h.encoding !== 'int16-cm-le-base64' || !(h.cols > 0 && h.rows > 0 && h.cell > 0)) return null;
    const bytes = base64Bytes(h.data);
    if (bytes.length < 2 * h.cols * h.rows) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const data = new Float64Array(h.cols * h.rows);
    for (let i = 0; i < data.length; i++) data[i] = view.getInt16(2 * i, true) / 100;
    return { cols: h.cols, rows: h.rows, cell: h.cell, ox: origin[0], oz: origin[1], data };
}

function clearanceMap(cols: number, rows: number, cell: number, walk: Uint8Array): Float32Array {
    const d = new Float32Array(cols * rows);
    const at = (c: number, r: number) => (c < 0 || r < 0 || c >= cols || r >= rows ? 0 : d[r * cols + c]);
    for (let i = 0; i < d.length; i++) d[i] = walk[i] ? Infinity : 0;
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const i = r * cols + c;
            if (!walk[i]) continue;
            d[i] = Math.min(d[i], at(c - 1, r) + 1, at(c, r - 1) + 1, at(c - 1, r - 1) + SQRT2, at(c + 1, r - 1) + SQRT2);
        }
    }
    for (let r = rows - 1; r >= 0; r--) {
        for (let c = cols - 1; c >= 0; c--) {
            const i = r * cols + c;
            if (!walk[i]) continue;
            d[i] = Math.min(d[i], at(c + 1, r) + 1, at(c, r + 1) + 1, at(c + 1, r + 1) + SQRT2, at(c - 1, r + 1) + SQRT2);
        }
    }
    for (let i = 0; i < d.length; i++) d[i] = walk[i] ? (d[i] - 0.5) * cell : 0;
    return d;
}

/** Decode a navgrid JSON produced by StarDust build_navgrid.py. */
export function decodeNavGrid(json: NavGridJson): NavGrid {
    if (!json || json.encoding !== 'bits-msb-rowmajor-base64') throw new Error('Unsupported nav grid encoding');
    const { cols, rows, cell } = json;
    if (!(cols > 0 && rows > 0 && cell > 0)) throw new Error('Invalid nav grid size');
    const bytes = base64Bytes(json.data);
    const walk = new Uint8Array(cols * rows);
    for (let i = 0; i < walk.length; i++) walk[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
    const clear = clearanceMap(cols, rows, cell, walk);
    const heights = json.heights ? decodeHeights(json.heights, json.origin) : null;
    return { cols, rows, cell, ox: json.origin[0], oz: json.origin[1], walk, clear, heights };
}

/** Floor elevation at world (x, z) from tiered height map, or fallback if absent. */
export function floorAt(g: NavGrid | null | undefined, x: number, z: number, fallback: number): number {
    const h = g?.heights;
    if (!h) return fallback;
    const fx = (x - h.ox) / h.cell - 0.5;
    const fz = (z - h.oz) / h.cell - 0.5;
    const c0 = Math.max(0, Math.min(h.cols - 1, Math.floor(fx)));
    const r0 = Math.max(0, Math.min(h.rows - 1, Math.floor(fz)));
    const c1 = Math.min(h.cols - 1, c0 + 1);
    const r1 = Math.min(h.rows - 1, r0 + 1);
    const tx = Math.max(0, Math.min(1, fx - c0));
    const tz = Math.max(0, Math.min(1, fz - r0));
    const a = h.data[r0 * h.cols + c0];
    const b = h.data[r0 * h.cols + c1];
    const c = h.data[r1 * h.cols + c0];
    const d = h.data[r1 * h.cols + c1];
    if (Math.max(a, b, c, d) - Math.min(a, b, c, d) > STEP_BLEND) {
        return tz < 0.5 ? (tx < 0.5 ? a : b) : (tx < 0.5 ? c : d);
    }
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}

const cellOf = (g: NavGrid, x: number, z: number): [number, number] => [
    Math.floor((x - g.ox) / g.cell),
    Math.floor((z - g.oz) / g.cell)
];
const centerOf = (g: NavGrid, c: number, r: number): [number, number] => [
    g.ox + (c + 0.5) * g.cell,
    g.oz + (r + 0.5) * g.cell
];
const inGrid = (g: NavGrid, c: number, r: number) => c >= 0 && r >= 0 && c < g.cols && r < g.rows;

export function walkableAt(g: NavGrid, x: number, z: number, radius = 0): boolean {
    const [c, r] = cellOf(g, x, z);
    if (!inGrid(g, c, r)) return false;
    const i = r * g.cols + c;
    return g.walk[i] === 1 && g.clear[i] >= radius;
}

export function clearanceAt(g: NavGrid, x: number, z: number): number {
    const [c, r] = cellOf(g, x, z);
    if (!inGrid(g, c, r) || g.walk[r * g.cols + c] !== 1) return -1;
    return g.clear[r * g.cols + c];
}

export function nearestWalkable(g: NavGrid, x: number, z: number, radius = 0): [number, number] | null {
    if (walkableAt(g, x, z, radius)) return [x, z];
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (let r = 0; r < g.rows; r++) {
        for (let c = 0; c < g.cols; c++) {
            const i = r * g.cols + c;
            if (!g.walk[i] || g.clear[i] < radius) continue;
            const [cx, cz] = centerOf(g, c, r);
            const d = (cx - x) ** 2 + (cz - z) ** 2;
            if (d < bestD) {
                bestD = d;
                best = [cx, cz];
            }
        }
    }
    return best;
}

function lineOfSight(g: NavGrid, a: [number, number], b: [number, number], radius = 0): boolean {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (g.cell * 0.25)));
    for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        if (!walkableAt(g, a[0] + dx * t, a[1] + dz * t, radius)) return false;
    }
    return true;
}

/** Obstacle-sliding collision constraint for free walking on the navgrid. */
export function constrainToGrid(g: NavGrid, from: [number, number], to: [number, number], radius = 0.1): [number, number] {
    const here = clearanceAt(g, from[0], from[1]);
    if (here < 0) return nearestWalkable(g, from[0], from[1], radius) ?? nearestWalkable(g, from[0], from[1], 0) ?? from;
    const r = Math.min(radius, here);
    if (lineOfSight(g, from, to, r)) return to;
    const xOnly: [number, number] = [to[0], from[1]];
    if (lineOfSight(g, from, xOnly, r)) return xOnly;
    const zOnly: [number, number] = [from[0], to[1]];
    if (lineOfSight(g, from, zOnly, r)) return zOnly;
    return from;
}

class MinHeap {
    private keys: number[] = [];
    private vals: number[] = [];

    get size() {
        return this.keys.length;
    }

    push(key: number, val: number) {
        const k = this.keys;
        const v = this.vals;
        let i = k.length;
        k.push(key);
        v.push(val);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (k[p] <= k[i]) break;
            [k[p], k[i]] = [k[i], k[p]];
            [v[p], v[i]] = [v[i], v[p]];
            i = p;
        }
    }

    pop(): number {
        const k = this.keys;
        const v = this.vals;
        const top = v[0];
        const lastK = k.pop()!;
        const lastV = v.pop()!;
        if (k.length) {
            k[0] = lastK;
            v[0] = lastV;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1;
                const r = l + 1;
                let m = i;
                if (l < k.length && k[l] < k[m]) m = l;
                if (r < k.length && k[r] < k[m]) m = r;
                if (m === i) break;
                [k[m], k[i]] = [k[i], k[m]];
                [v[m], v[i]] = [v[i], v[m]];
                i = m;
            }
        }
        return top;
    }
}

const NEIGHBOURS: [number, number, number][] = [
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2]
];

function smoothPath(g: NavGrid, points: [number, number][], radius = 0): [number, number][] {
    if (points.length <= 2) return points.slice();
    const out: [number, number][] = [points[0]];
    let anchor = 0;
    while (anchor < points.length - 1) {
        let next = points.length - 1;
        while (next > anchor + 1 && !lineOfSight(g, points[anchor], points[next], radius)) next--;
        out.push(points[next]);
        anchor = next;
    }
    return out;
}

export function pathLength(points: [number, number][]): number {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    }
    return total;
}

function findPath(
    g: NavGrid,
    from: [number, number],
    to: [number, number],
    radius: number
): { points: [number, number][]; length: number; reached: boolean; goalOffset: number } | null {
    const start = nearestWalkable(g, from[0], from[1], radius);
    const goal = nearestWalkable(g, to[0], to[1], radius);
    if (!start || !goal) return null;
    const [sc, sr] = cellOf(g, start[0], start[1]);
    const [gc, gr] = cellOf(g, goal[0], goal[1]);
    const { cols, rows, cell, walk, clear } = g;
    const comfort = 0.22;
    const wallPenalty = 2.5;
    const pass = (c: number, r: number) => inGrid(g, c, r) && walk[r * cols + c] === 1 && clear[r * cols + c] >= radius;
    const startI = sr * cols + sc;
    const goalI = gr * cols + gc;
    const gScore = new Float32Array(cols * rows).fill(Infinity);
    const parent = new Int32Array(cols * rows).fill(-1);
    const closed = new Uint8Array(cols * rows);
    const h = (c: number, r: number) => {
        const dc = Math.abs(c - gc);
        const dr = Math.abs(r - gr);
        return (Math.max(dc, dr) + (SQRT2 - 1) * Math.min(dc, dr)) * cell;
    };
    const open = new MinHeap();
    gScore[startI] = 0;
    open.push(h(sc, sr), startI);
    let found = false;
    while (open.size) {
        const cur = open.pop();
        if (closed[cur]) continue;
        closed[cur] = 1;
        if (cur === goalI) { found = true; break; }
        const cc = cur % cols;
        const cr = (cur - cc) / cols;
        for (const [dc, dr, w] of NEIGHBOURS) {
            const nc = cc + dc;
            const nr = cr + dr;
            if (!pass(nc, nr)) continue;
            if (dc !== 0 && dr !== 0 && (!pass(cc + dc, cr) || !pass(cc, cr + dr))) continue;
            const ni = nr * cols + nc;
            if (closed[ni]) continue;
            const near = Math.max(0, (comfort - clear[ni]) / comfort);
            const cost = gScore[cur] + w * cell * (1 + wallPenalty * near);
            if (cost < gScore[ni]) {
                gScore[ni] = cost;
                parent[ni] = cur;
                open.push(cost + h(nc, nr), ni);
            }
        }
    }
    let endI = goalI;
    if (!found) {
        let bestD = Infinity;
        for (let i = 0; i < closed.length; i++) {
            if (!closed[i]) continue;
            const c = i % cols;
            const r = (i - c) / cols;
            const [cx, cz] = centerOf(g, c, r);
            const d = (cx - to[0]) ** 2 + (cz - to[1]) ** 2;
            if (d < bestD) { bestD = d; endI = i; }
        }
    }
    const cells: number[] = [];
    for (let i = endI; i !== -1; i = parent[i]) cells.push(i);
    cells.reverse();
    let points = cells.map((i) => {
        const c = i % cols;
        return centerOf(g, c, (i - c) / cols);
    });
    const end = found ? goal : points[points.length - 1];
    points[0] = start;
    points[points.length - 1] = end;
    points = smoothPath(g, points, radius);
    return {
        points,
        length: pathLength(points),
        reached: found,
        goalOffset: Math.hypot(end[0] - to[0], end[1] - to[1])
    };
}

/** Plan a collision-free route over the navgrid and lift it onto the tiered floor. */
export function planNavGridRoute(
    g: NavGrid,
    from: [number, number],
    to: [number, number],
    defaultFloorY: number
): GridRouteResult | null {
    const radii = [0.06, 0.03, 0];
    let best: ReturnType<typeof findPath> = null;
    for (const radius of radii) {
        const res = findPath(g, from, to, radius);
        if (!res) continue;
        if (res.reached) { best = res; break; }
        if (!best || res.goalOffset < best.goalOffset) best = res;
    }
    if (!best) return null;

    // Sample points along each smoothed segment so the floor ribbon hugs steps and risers.
    const worldPoints: Vec3Tuple[] = [];
    const pts = best.points;
    for (let i = 0; i < pts.length; i++) {
        const [ax, az] = pts[i];
        if (i === 0) {
            worldPoints.push([ax, floorAt(g, ax, az, defaultFloorY) + 0.14, az]);
            continue;
        }
        const [px, pz] = pts[i - 1];
        const seg = Math.hypot(ax - px, az - pz);
        const steps = Math.max(1, Math.ceil(seg / 0.35));
        for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            const x = px + (ax - px) * t;
            const z = pz + (az - pz) * t;
            worldPoints.push([x, floorAt(g, x, z, defaultFloorY) + 0.14, z]);
        }
    }

    return {
        points2D: best.points,
        worldPoints,
        length: best.length,
        reached: best.reached
    };
}

const SYNONYMS: Record<string, string[]> = {
    darwaza: ['door'], darwaja: ['door'], dwar: ['door'], gate: ['door', 'entrance'], exit: ['exit', 'door'],
    khidki: ['window'], khirki: ['window'],
    kursi: ['chair', 'seat'],
    seedhi: ['stairs'], sidhi: ['stairs'], steps: ['stairs'],
    screen: ['screen', 'projector'],
    manch: ['stage'], stage: ['stage', 'podium'], seat: ['seat', 'chair', 'seating'], seats: ['seat', 'chair', 'seating'],
    aag: ['fire', 'extinguisher'], speaker: ['speaker', 'sound'], parda: ['curtain']
};

const STOPWORDS = new Set([
    'the', 'a', 'an', 'to', 'is', 'are', 'where', 'find', 'show', 'me', 'my', 'take', 'go', 'nearest',
    'kahan', 'kaha', 'hai', 'ka', 'ki', 'ke', 'ko', 'mujhe', 'jana', 'dikhao', 'batao', 'wala', 'wali'
]);

function editDistance(a: string, b: string, max: number): number {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        let rowMin = i;
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            rowMin = Math.min(rowMin, cur[j]);
        }
        if (rowMin > max) return max + 1;
        prev = cur;
    }
    return prev[b.length];
}

/** Rank POIs using name, category, keywords, and English/Hinglish synonyms. */
export function searchVenuePois(pois: VenuePoi[], query: string): VenuePoi[] {
    const q = query.trim().toLowerCase();
    if (!q) return pois.slice();
    const terms = q.split(/[\s,?!.]+/).filter((w) => w && !STOPWORDS.has(w));
    if (!terms.length) return pois.slice();
    const scored: { poi: VenuePoi; score: number }[] = [];
    for (const poi of pois) {
        const fields = [
            poi.name.toLowerCase(),
            (poi.category || '').toLowerCase(),
            ...(poi.keywords ?? []).map((k) => k.toLowerCase())
        ];
        let score = 0;
        for (const term of terms) {
            const variants: [string, number][] = [[term, 1], ...(SYNONYMS[term] ?? []).map((s): [string, number] => [s, 0.9])];
            let best = 0;
            for (const [t, factor] of variants) {
                fields.forEach((field, index) => {
                    const weight = (index === 0 ? 3 : 1) * factor;
                    const parts = field.split(/[\s/()-]+/).filter(Boolean);
                    if (field === t) best = Math.max(best, 5 * weight);
                    else if (field.startsWith(t) || parts.some((w) => w.startsWith(t))) best = Math.max(best, 3 * weight);
                    else if (field.includes(t)) best = Math.max(best, 1.5 * weight);
                    else if (t.length >= 4) {
                        const max = t.length >= 7 ? 2 : 1;
                        if (parts.some((w) => w.length >= 3 && editDistance(t, w, max) <= max)) best = Math.max(best, 1.2 * weight);
                    }
                });
            }
            if (best === 0) { score = 0; break; }
            score += best;
        }
        if (score > 0) scored.push({ poi, score });
    }
    scored.sort((a, b) => b.score - a.score || a.poi.name.localeCompare(b.poi.name));
    return scored.map((s) => s.poi);
}

/** Next concise turn-by-turn instruction for a 2D route. */
export function nextNavInstruction(points: [number, number][], goalName = ''): string {
    if (points.length < 2) return goalName ? `You have arrived: ${goalName}` : 'You have arrived';
    const total = pathLength(points);
    if (total < 0.6) return goalName ? `You have arrived: ${goalName}` : 'You have arrived';
    let along = 0;
    for (let i = 1; i < points.length - 1; i++) {
        const a = points[i - 1], b = points[i], c = points[i + 1];
        along += Math.hypot(b[0] - a[0], b[1] - a[1]);
        const h1x = b[0] - a[0], h1z = b[1] - a[1];
        const h2x = c[0] - b[0], h2z = c[1] - b[1];
        if (Math.hypot(h1x, h1z) < 1e-6 || Math.hypot(h2x, h2z) < 1e-6) continue;
        const deg = (Math.atan2(h1x * h2z - h1z * h2x, h1x * h2x + h1z * h2z) * 180) / Math.PI;
        const size = Math.abs(deg);
        if (size < 25) continue;
        const side = deg > 0 ? 'right' : 'left';
        const text = size < 60 ? `Bear ${side}` : size > 135 ? `Turn sharply ${side}` : `Turn ${side}`;
        const dist = along < 10 ? along.toFixed(1) : String(Math.round(along));
        return along < 0.6 ? `${text} now` : `${text} in ${dist} m`;
    }
    const dist = total < 10 ? total.toFixed(1) : String(Math.round(total));
    return `Straight on ${dist} m${goalName ? ` to ${goalName}` : ''}`;
}
