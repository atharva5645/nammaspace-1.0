import {
    Application, Asset, BLEND_ADDITIVEALPHA, BLEND_NORMAL, Color, CULLFACE_NONE, Entity, FILLMODE_FILL_WINDOW, LAYERID_IMMEDIATE, Mesh, MeshInstance,
    PRIMITIVE_TRIANGLES, Quat, RESOLUTION_AUTO, StandardMaterial, XRSPACE_LOCALFLOOR, XRTYPE_AR
} from 'playcanvas';

import type { SceneConfig, Vec3Tuple } from '../types/scene';

import { headingOf, sceneToPhone } from './arMath';
import type { Alignment } from './arMath';

const DEG = 180 / Math.PI;
/** Rings that travel outward over the floor at the destination, to catch the eye from across a room. */
const HALOS = 3;
const HALO_CYCLE_S = 1.9;
const HALO_SPREAD_M = 1.5;

export type PhonePose = { position: Vec3Tuple; forward: Vec3Tuple; up: Vec3Tuple };

function flatMaterial(color: string): StandardMaterial {
    const material = new StandardMaterial();
    material.useLighting = false;
    material.useFog = false;
    material.diffuse = new Color(0, 0, 0);
    material.emissive = new Color().fromString(color);
    material.cull = CULLFACE_NONE;
    material.update();
    return material;
}

/** A material that can be faded. Each thing that fades needs its own, as opacity is set on it. */
function glowMaterial(color: string, additive = false): StandardMaterial {
    const material = flatMaterial(color);
    material.blendType = additive ? BLEND_ADDITIVEALPHA : BLEND_NORMAL;
    material.depthWrite = false;
    material.update();
    return material;
}

/** Draws the route over the camera picture. Everything outside the drawings stays transparent. */
export class ArScene {
    readonly app: Application;
    onFrame: ((pose: PhonePose) => void) | null = null;
    onXrEnd: (() => void) | null = null;
    private readonly camera: Entity;
    /** Holds the scene frame; its children use scene coordinates. */
    private readonly root: Entity;
    private readonly arrows: Entity[] = [];
    private readonly chevronMeshes: [Mesh, StandardMaterial][];
    private readonly pin: Entity;
    private readonly ring: Entity;
    /** The destination beacon: a pin that bobs over rings travelling outward, under a beam of light. */
    private readonly beacon: Entity;
    private readonly halos: { entity: Entity; material: StandardMaterial }[] = [];
    private readonly beam: StandardMaterial;
    private readonly pinBody: Entity;
    private time = 0;

    /** `smooth` edges suit drawings over a picture, but make a 3D scene several times slower to draw. */
    constructor(canvas: HTMLCanvasElement, smooth = true) {
        this.app = new Application(canvas, { graphicsDeviceOptions: { alpha: true, antialias: smooth } });
        this.app.graphicsDevice.maxPixelRatio = Math.min(2, window.devicePixelRatio);
        this.app.setCanvasFillMode(FILLMODE_FILL_WINDOW);
        this.app.setCanvasResolution(RESOLUTION_AUTO);

        // Entities can only be made once the app exists
        this.camera = new Entity('phone');
        this.root = new Entity('scene');
        this.beacon = new Entity('destination');
        this.pin = new Entity('pin');
        this.pinBody = new Entity('pin-body');
        this.ring = new Entity('route-end');
        this.camera.addComponent('camera', { clearColor: new Color(0, 0, 0, 0), nearClip: 0.05, farClip: 100, fov: 60 });
        this.app.root.addChild(this.camera);
        this.app.root.addChild(this.root);
        this.root.enabled = false;

        const blue = flatMaterial('#2f7bff'), white = flatMaterial('#ffffff'), red = flatMaterial('#ff4d4d');
        this.chevronMeshes = [[this.chevron(0.2, 0.19, 0), white], [this.chevron(0.17, 0.12, 0.008), blue]];

        const point = new Entity('tip');
        point.addComponent('render', { type: 'cone', material: red, layers: [LAYERID_IMMEDIATE] });
        point.setLocalScale(0.24, 0.34, 0.24);
        point.setLocalEulerAngles(180, 0, 0);
        point.setLocalPosition(0, 0.17, 0);
        const ball = new Entity('ball');
        ball.addComponent('render', { type: 'sphere', material: red, layers: [LAYERID_IMMEDIATE] });
        ball.setLocalScale(0.28, 0.28, 0.28);
        ball.setLocalPosition(0, 0.38, 0);
        const dot = new Entity('dot');
        dot.addComponent('render', { type: 'sphere', material: white, layers: [LAYERID_IMMEDIATE] });
        dot.setLocalScale(0.13, 0.13, 0.31);
        dot.setLocalPosition(0, 0.38, 0);
        [point, ball, dot].forEach((part) => this.pinBody.addChild(part));
        this.pin.addChild(this.pinBody);
        this.ring.addComponent('render', { type: 'torus', material: white, layers: [LAYERID_IMMEDIATE] });

        // Rings travelling outward over the floor, a beam above them, and the pin bobbing in between
        for (let i = 0; i < HALOS; i++) {
            const material = glowMaterial('#ff4d4d');
            const entity = new Entity(`halo-${i}`);
            entity.addComponent('render', { type: 'torus', material, layers: [LAYERID_IMMEDIATE] });
            this.beacon.addChild(entity);
            this.halos.push({ entity, material });
        }
        this.beam = glowMaterial('#ff6a6a', true);
        const beam = new Entity('beam');
        beam.addComponent('render', { type: 'cylinder', material: this.beam, layers: [LAYERID_IMMEDIATE] });
        // A thin shaft of light standing over the place, to find it across a room without hiding it
        beam.setLocalScale(0.1, 4, 0.1);
        beam.setLocalPosition(0, 2.2, 0);
        this.beacon.addChild(beam);
        this.beacon.addChild(this.pin);

        this.root.addChild(this.beacon);
        this.root.addChild(this.ring);

        this.app.on('update', (dt: number) => this.frame(dt));
        // The session only counts as closed once these handlers have run, so react after that
        this.app.xr?.on('end', () => window.setTimeout(() => this.onXrEnd?.()));
        this.app.start();
        window.addEventListener('resize', this.resize);
    }

    private readonly resize = () => {
        if (!this.app.xr?.active) this.app.resizeCanvas();
    };

    /**
     * Shows the 3D scene itself instead of a camera picture, for when the camera looks the other way.
     * The drawings stay on top of it, as they are drawn in a later layer.
     */
    showModel(scene: SceneConfig, unitsPerMetre: number): Promise<void> {
        this.camera.camera!.clearColor = new Color().fromString(scene.camera.clearColor ?? '#0c0d12');
        this.app.graphicsDevice.maxPixelRatio = 1;
        this.app.resizeCanvas();
        this.app.scene.gsplat.splatBudget = scene.splatBudget ?? 500000;
        this.app.scene.gsplat.splatBudgetMode = scene.splatBudgetMode ?? 'limit';
        const asset = new Asset(scene.id, 'gsplat', { url: scene.asset });
        this.app.assets.add(asset);
        return new Promise((resolve, reject) => {
            asset.once('error', () => reject(new Error('The 3D scene could not be loaded. Reload the page to try again.')));
            asset.ready(() => {
                const model = new Entity('model'), metres = new Entity('metres');
                model.addComponent('gsplat', { asset, unified: true });
                model.setLocalPosition(...scene.transform.position);
                model.setLocalEulerAngles(...scene.transform.rotation);
                model.setLocalScale(...scene.transform.scale);
                metres.setLocalScale(1 / unitsPerMetre, 1 / unitsPerMetre, 1 / unitsPerMetre);
                metres.addChild(model);
                this.app.root.addChild(metres);
                resolve();
            });
            this.app.assets.load(asset);
        });
    }

    /** A flat arrow head on the floor that points along -Z. */
    private chevron(halfWidth: number, thickness: number, height: number): Mesh {
        const depth = 0.24;
        const outline = [
            [0, -depth / 2 - thickness / 2], [halfWidth, depth / 2 - thickness / 2], [halfWidth, depth / 2 + thickness / 2],
            [0, -depth / 2 + thickness / 2], [-halfWidth, depth / 2 + thickness / 2], [-halfWidth, depth / 2 - thickness / 2]
        ];
        const mesh = new Mesh(this.app.graphicsDevice);
        mesh.setPositions(outline.flatMap(([x, z]) => [x, height, z]));
        mesh.setNormals(outline.flatMap(() => [0, 1, 0]));
        mesh.setIndices([0, 3, 1, 1, 3, 2, 0, 5, 3, 5, 4, 3]);
        mesh.update(PRIMITIVE_TRIANGLES);
        return mesh;
    }

    private arrow(index: number): Entity {
        while (this.arrows.length <= index) {
            const entity = new Entity(`arrow-${this.arrows.length}`);
            entity.addComponent('render', {
                layers: [LAYERID_IMMEDIATE],
                meshInstances: this.chevronMeshes.map(([mesh, material]) => new MeshInstance(mesh, material))
            });
            this.root.addChild(entity);
            this.arrows.push(entity);
        }
        return this.arrows[index];
    }

    /** Starts tracked AR. Call in a tap handler. `overlay` stays visible on top of the camera picture. */
    async startXr(overlay: HTMLElement): Promise<void> {
        const xr = this.app.xr;
        if (!xr) throw new Error('AR is not available.');
        if (!xr.isAvailable(XRTYPE_AR)) {
            await new Promise<void>((resolve, reject) => {
                const timer = window.setTimeout(() => reject(new Error('AR is not available.')), 2000);
                xr.once(`available:${XRTYPE_AR}`, () => {
                    window.clearTimeout(timer);
                    resolve();
                });
            });
        }
        xr.domOverlay.root = overlay;
        await new Promise<void>((resolve, reject) => {
            xr.start(this.camera.camera!, XRTYPE_AR, XRSPACE_LOCALFLOOR, {
                callback: (error) => (error ? reject(error) : resolve())
            });
        });
    }

    /** Places the camera by hand, for phones without tracked AR. */
    setCamera(position: Vec3Tuple, rotation: [number, number, number, number], fov: number) {
        this.camera.setPosition(...position);
        this.camera.setRotation(new Quat(...rotation));
        this.camera.camera!.fov = fov;
    }

    /** Places the camera by its viewing direction. */
    lookAlong(position: Vec3Tuple, forward: Vec3Tuple, up: Vec3Tuple, fov: number) {
        this.camera.setPosition(...position);
        this.camera.lookAt(position[0] + forward[0], position[1] + forward[1], position[2] + forward[2], ...up);
        this.camera.camera!.fov = fov;
    }

    /** Draws arrows at `arrows`, a ring at `end` and a pin at `place`, all in scene coordinates. */
    showRoute(alignment: Alignment, arrows: Vec3Tuple[], end: Vec3Tuple, place: Vec3Tuple) {
        const size = alignment.unitsPerMetre;
        this.root.setLocalPosition(...sceneToPhone(alignment, [0, 0, 0]));
        this.root.setLocalEulerAngles(0, -alignment.yaw * DEG, 0);
        this.root.setLocalScale(1 / size, 1 / size, 1 / size);
        this.root.enabled = true;

        for (let i = 0; i < Math.max(arrows.length, this.arrows.length); i++) {
            const entity = this.arrow(i);
            entity.enabled = i < arrows.length;
            if (!entity.enabled) continue;
            const next = arrows[i + 1] ?? end;
            const direction: Vec3Tuple = [next[0] - arrows[i][0], next[1] - arrows[i][1], next[2] - arrows[i][2]];
            const flat = Math.hypot(direction[0], direction[2]);
            if (flat < 0.1 * size) {
                entity.enabled = false;
                continue;
            }
            entity.setLocalPosition(arrows[i][0], arrows[i][1] + 0.02 * size, arrows[i][2]);
            entity.setLocalEulerAngles(Math.atan2(direction[1], flat) * DEG, headingOf(direction) * DEG + 180, 0);
            entity.setLocalScale(size, size, size);
        }
        this.ring.setLocalPosition(end[0], end[1] + 0.03 * size, end[2]);
        this.ring.setLocalScale(0.6 * size, 0.2 * size, 0.6 * size);
        this.beacon.setLocalPosition(...place);
        this.beacon.setLocalScale(size, size, size);
    }

    /**
     * Moves the destination beacon: the pin bobs and turns, rings travel outward over the floor and
     * fade, and the beam above breathes. All of it is driven by the clock, so it reads as alive even
     * while the visitor stands still.
     */
    private animateBeacon() {
        const bob = Math.sin(this.time * 2.2) * 0.06;
        this.pinBody.setLocalPosition(0, bob, 0);
        this.pinBody.setLocalEulerAngles(0, this.time * 60, 0);

        this.halos.forEach(({ entity, material }, i) => {
            // Each ring is a third of a cycle behind the one before it, so one is always setting out
            const phase = ((this.time / HALO_CYCLE_S) + i / HALOS) % 1;
            const spread = 0.25 + phase * HALO_SPREAD_M;
            // Fades out as it travels, and eases in over the first tenth so it does not pop
            material.opacity = Math.min(1, phase * 10) * (1 - phase) ** 1.6 * 0.85;
            material.update();
            entity.setLocalScale(spread, 0.05 + phase * 0.05, spread);
            entity.setLocalPosition(0, 0.02, 0);
        });

        this.beam.opacity = 0.22 + Math.sin(this.time * 2.2) * 0.07;
        this.beam.update();
    }

    hideRoute() {
        this.root.enabled = false;
    }

    private frame(dt: number) {
        this.time += dt;
        const position = this.camera.getPosition(), forward = this.camera.forward, up = this.camera.up;
        if (this.root.enabled) this.animateBeacon();
        this.onFrame?.({
            position: [position.x, position.y, position.z],
            forward: [forward.x, forward.y, forward.z],
            up: [up.x, up.y, up.z]
        });
    }

    destroy() {
        this.onFrame = null;
        this.onXrEnd = null;
        window.removeEventListener('resize', this.resize);
        if (this.app.xr?.active) {
            this.onXrEnd = () => this.app.destroy();
            this.app.xr.end();
        } else {
            this.app.destroy();
        }
    }
}
