import type { SceneTransform } from '../types/scene';

export type Point2 = [number, number];
type Point3 = [number, number, number];

/** The volume behind a lasso: its outline on screen (-1..1), the view it was drawn in, and a depth range. */
export type Volume = { matrix: number[]; polygon: Point2[]; near: number; far: number };

export type Patch = Volume & {
    /** World point in the middle of the hole, and the world point that is moved onto it. */
    target: Point3;
    source: Point3;
    yaw: number;
    offset: Point3;
    /** Size change of the copied part; rooms are not all measured in the same unit. */
    scale?: number;
    /** How far behind the cut surface the copied part may reach. */
    slack?: number;
    /** The room the part was copied from, when it is not the patched room itself. */
    from?: { asset: string; transform: SceneTransform };
};

const MAX_POINTS = 32;

/** Evenly thins a hand-drawn outline: every point costs shader time for every splat. */
export function simplifyLasso(points: Point2[]): Point2[] {
    if (points.length <= MAX_POINTS) return points;
    return Array.from({ length: MAX_POINTS }, (_, i) => points[Math.floor(i * points.length / MAX_POINTS)]);
}

const num = (value: number) => value.toFixed(6);

/** Shader test "is this world point inside the volume?", with the volume written in as constants. */
function volumeTest(name: string, { matrix, polygon }: Volume, near: number, far: number, wgsl: boolean): string {
    const n = polygon.length;
    const vec2 = wgsl ? 'vec2f' : 'vec2', vec4 = wgsl ? 'vec4f' : 'vec4', mat4 = wgsl ? 'mat4x4f' : 'mat4';
    const points = polygon.map(([x, y]) => `${vec2}(${num(x)}, ${num(y)})`).join(', ');
    const values = matrix.map(num).join(', ');
    return wgsl ? `
fn ${name}(p: vec3f) -> bool {
    let clip = ${mat4}(${values}) * ${vec4}(p, 1.0);
    if (clip.w < ${num(near)} || clip.w > ${num(far)}) { return false; }
    let s = clip.xy / clip.w;
    var poly = array<vec2f, ${n}>(${points});
    var hit = false;
    for (var i = 0; i < ${n}; i++) {
        let a = poly[i];
        let b = poly[(i + 1) % ${n}];
        if ((a.y > s.y) != (b.y > s.y)) {
            if (s.x < (b.x - a.x) * (s.y - a.y) / (b.y - a.y) + a.x) { hit = !hit; }
        }
    }
    return hit;
}` : `
bool ${name}(vec3 p) {
    vec4 clip = ${mat4}(${values}) * ${vec4}(p, 1.0);
    if (clip.w < ${num(near)} || clip.w > ${num(far)}) return false;
    vec2 s = clip.xy / clip.w;
    vec2 poly[${n}] = vec2[${n}](${points});
    bool hit = false;
    for (int i = 0; i < ${n}; i++) {
        vec2 a = poly[i];
        vec2 b = poly[(i + 1) % ${n}];
        if ((a.y > s.y) != (b.y > s.y)) {
            if (s.x < (b.x - a.x) * (s.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
        }
    }
    return hit;
}`;
}

/** Splat shader code that shows only what is inside `keep` (or everything), minus what is inside `cuts`. */
export function maskModifier(keep: Patch | null, cuts: Volume[]): { glsl: string; wgsl: string } {
    const build = (wgsl: boolean) => {
        const tests = cuts.map((cut, i) => volumeTest(`nsPatchCut${i}`, cut, 0.05, cut.far, wgsl));
        // The fill may sit a little behind the surface that was cut, e.g. the floor behind a removed chair
        if (keep) tests.push(volumeTest('nsPatchKeep', keep, keep.near, keep.far + (keep.slack ?? 0.6), wgsl));
        const hidden = [...cuts.map((_, i) => `nsPatchCut${i}(center)`), ...(keep ? ['!nsPatchKeep(center)'] : [])].join(' || ') || 'false';
        return wgsl ? `${tests.join('\n')}
fn modifySplatCenter(center: ptr<function, vec3f>) {}
fn modifySplatRotationScale(originalCenter: vec3f, modifiedCenter: vec3f, rotation: ptr<function, vec4f>, scale: ptr<function, vec3f>) {}
fn modifySplatColor(center: vec3f, color: ptr<function, vec4f>) { if (${hidden}) { (*color).a = 0.0; } }
` : `${tests.join('\n')}
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {}
void modifySplatColor(vec3 center, inout vec4 color) { if (${hidden}) color.a = 0.0; }
`;
    };
    return { glsl: build(false), wgsl: build(true) };
}
