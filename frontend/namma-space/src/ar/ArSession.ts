import { DEVICETYPE_WEBGL2, XrManager, XRTYPE_AR } from 'playcanvas';

import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneConfig, Vec3Tuple, VenuePoi } from '../types/scene';

import {
    alignFromSighting, arrowPoints, guide, OFF_ROUTE_M, phoneHeading, phoneToScene, pointAhead, routeProgress, sceneToPhone, simplifyRoute,
    walkSteps
} from './arMath';
import type { Alignment, Guidance } from './arMath';
import { ArScene } from './ArScene';
import type { PhonePose } from './ArScene';
import { CameraLocating, OFFLINE } from './cameraLocating';
import { SensorTracking } from './sensorTracking';

/** 'world': tracked AR. 'sensors': camera, gyroscope and step counting. 'laptop': position from the webcam picture. */
export type TrackingMode = 'world' | 'sensors' | 'laptop';
export type ArSupport = TrackingMode | 'none' | 'insecure';
/** Where a laptop's camera points: back at the person carrying it, or where they walk. */
export type CameraFacing = 'me' | 'ahead';

/** How high people hold a phone above the floor. */
const PHONE_HEIGHT_M = 1.4;
const ARROW_SPACING_M = 0.7;
const ARROW_REACH_M = 9;
const REPLAN_MS = 2000;
/** Corners smaller than this are noise in the map. */
const SMOOTH_M = 0.25;
const STATUS_MS = 150;
const LOST_MS = 1500;
/** The 3D view of a laptop: eye height, and how far down it looks so that the arrows are in view. */
const EYE_HEIGHT_M = 1.55;
const LOOK_DOWN = 0.25;
const MODEL_FOV = 60;
/**
 * How fast the walk is carried along the route while there is no fix to place the camera.
 *
 * Near a stage or a plain wall there is little for the camera to recognise and fixes can stop for
 * seconds at a time. Rather than leaving the visitor stuck where they were last seen, the walk is
 * assumed to continue along the route at an ordinary indoor walking pace, until a fix corrects it.
 * It is an assumption, not a measurement: the display says so by staying amber throughout.
 */
const CARRY_M_S = 1.1;

export type ArStatus = {
    /** Null until the position is set and a route is found. */
    guidance: Guidance | null;
    noRoute: boolean;
    lost: boolean;
    /** Scene position and heading, null until the position is set. */
    position: Vec3Tuple | null;
    heading: number;
    route: Vec3Tuple[];
    /** True while the view is being carried forward with no recent fix to correct it. */
    coasting: boolean;
    /** Fixes a second from the position finder, and how long the last one took. */
    fixRate: number;
    latencyMs: number;
};

export async function detectSupport(): Promise<ArSupport> {
    if (!window.isSecureContext) return 'insecure';
    if (await XrManager.isDeviceSupported(DEVICETYPE_WEBGL2, XRTYPE_AR).catch(() => false)) return 'world';
    const phone = navigator.maxTouchPoints > 0 && window.matchMedia('(pointer: coarse)').matches;
    if (phone && navigator.mediaDevices && window.DeviceOrientationEvent && window.DeviceMotionEvent) return 'sensors';
    return !phone && navigator.mediaDevices ? 'laptop' : 'none';
}

/** One AR walk: tracks the phone, keeps it tied to the scene, and guides it to a place. */
export class ArSession {
    onStatus: ((status: ArStatus) => void) | null = null;
    onEnd: ((reason?: string) => void) | null = null;
    private readonly grid: WalkableGrid;
    private readonly scene: ArScene;
    private readonly space: SceneConfig;
    private readonly sensors: SensorTracking;
    private readonly locating: CameraLocating;
    private readonly facing: CameraFacing | null;
    private view: { position: Vec3Tuple; forward: Vec3Tuple; up: Vec3Tuple } | null = null;
    private mode: TrackingMode | null = null;
    private pose: PhonePose | null = null;
    private sensorPosition: Vec3Tuple = [0, PHONE_HEIGHT_M, 0];
    private alignment: Alignment | null = null;
    private target: VenuePoi | null = null;
    private route: Vec3Tuple[] = [];
    private arrived: Guidance | null = null;
    private plannedAt = -Infinity;
    private statusAt = -Infinity;
    private frameAt = 0;
    private coasting = false;
    /** Where the walk has been carried to since the last fix, and when it was last moved on. */
    private carried: { point: Vec3Tuple; heading: number; at: number } | null = null;
    private readonly watchdog: number;

    constructor(canvas: HTMLCanvasElement, video: HTMLVideoElement, grid: WalkableGrid, space: SceneConfig, facing: CameraFacing | null) {
        this.grid = grid;
        this.space = space;
        this.facing = facing;
        this.scene = new ArScene(canvas, facing !== 'me');
        this.scene.onFrame = (pose) => this.frame(pose);
        this.scene.onXrEnd = () => this.onEnd?.();
        this.sensors = new SensorTracking(video, (count) => this.step(count));
        this.locating = new CameraLocating(video, grid.unitsPerMetre, facing === 'ahead');
        this.locating.onClosed = () => this.onEnd?.(`The position finder stopped. ${OFFLINE}`);
        // Tracked AR sends no frames at all while it is lost
        this.watchdog = window.setInterval(() => {
            if (this.mode && performance.now() - this.frameAt > LOST_MS) this.report(null, true);
        }, 500);
    }

    /** Opens the camera. Call directly in a tap handler. Returns the mode that started. */
    async start(preferred: TrackingMode, overlay: HTMLElement): Promise<TrackingMode> {
        let mode = preferred;
        if (mode === 'world') {
            try {
                await this.scene.startXr(overlay);
            } catch (reason) {
                if (reason instanceof DOMException && reason.name === 'NotAllowedError') {
                    throw new Error('AR access is off. Allow it for this site in the browser settings, then try again.');
                }
                console.warn('Tracked AR did not start, using the motion sensors:', reason);
                mode = 'sensors';
            }
        }
        if (mode === 'sensors') await this.sensors.start();
        this.frameAt = performance.now();
        this.mode = mode;
        return mode;
    }

    /** Starts on a laptop. Its position is found from the picture, so it needs no `align`. */
    async startLaptop(): Promise<TrackingMode> {
        await this.locating.start(this.space.id);
        if (this.facing === 'me') await this.scene.showModel(this.space, this.grid.unitsPerMetre);
        this.alignment = { yaw: 0, unitsPerMetre: this.grid.unitsPerMetre, scenePoint: [0, 0, 0], phonePoint: [0, 0, 0] };
        this.frameAt = performance.now();
        this.mode = 'laptop';
        return this.mode;
    }

    useCamera(deviceId: string): Promise<void> {
        return this.locating.openCamera(deviceId);
    }

    /**
     * Puts the view where the camera is right now. False while the camera is not known.
     *
     * Every drawn frame asks the model, not the position finder, so the view moves at the rate the
     * screen draws rather than the rate answers come back, and a missed answer changes nothing.
     */
    private followLaptop(now: number): boolean {
        const filtered = this.locating.filter.sample(now / 1000);
        if (!filtered) {
            this.view = null;
            this.coasting = false;
            return false;
        }
        this.coasting = filtered.coasting;
        const { unitsPerMetre } = this.grid;
        let [position, forward, up] = [filtered.pose.position, filtered.pose.forward, filtered.pose.up];
        if (this.facing === 'me') {
            // The camera looks back, so the person walks the opposite way
            const heading = phoneHeading(forward, up) + Math.PI;
            forward = [Math.sin(heading), -LOOK_DOWN, Math.cos(heading)];
            up = [0, 1, 0];
            position = [position[0], this.grid.floorY(position[0], position[2]) + EYE_HEIGHT_M * unitsPerMetre, position[2]];
        }
        position = [position[0] / unitsPerMetre, position[1] / unitsPerMetre, position[2] / unitsPerMetre];
        this.view = { position, forward, up };
        this.scene.lookAlong(position, forward, up, this.facing === 'me' ? MODEL_FOV : this.locating.fov);
        return true;
    }

    /** Sets the position: the person stands at `standing` and points the phone at `landmark`. */
    align(standing: Vec3Tuple, landmark: Vec3Tuple): boolean {
        const { pose } = this;
        if (!pose || !this.mode || (this.mode === 'sensors' && !this.sensors.rotation)) return false;
        const [x, y, z] = pose.position;
        // Tracked AR estimates the floor height. Use it only when it fits someone holding a phone.
        const floor = this.mode === 'world' && y > 0.6 && y < 2.2 ? 0 : y - PHONE_HEIGHT_M;
        const alignment = alignFromSighting({
            standing,
            landmark,
            phoneFloor: [x, floor, z],
            heading: phoneHeading(pose.forward, pose.up),
            unitsPerMetre: this.grid.unitsPerMetre
        });
        if (!alignment) return false;
        this.alignment = alignment;
        this.clearRoute();
        return true;
    }

    /** Sets where to walk to, or null to stop guiding and clear the route. */
    goTo(target: VenuePoi | null) {
        this.target = target;
        this.clearRoute();
    }

    private clearRoute() {
        this.route = [];
        this.arrived = null;
        this.plannedAt = -Infinity;
        this.statusAt = -Infinity;
        this.scene.hideRoute();
    }

    private step(count: number) {
        const { alignment, pose, grid } = this;
        if (!alignment || !pose) return;
        const from = phoneToScene(alignment, this.sensorPosition);
        const [x, z] = walkSteps(grid, from, phoneHeading(pose.forward, pose.up) + alignment.yaw, count, this.route);
        this.sensorPosition = sceneToPhone(alignment, [x, grid.floorY(x, z) + PHONE_HEIGHT_M * grid.unitsPerMetre, z]);
    }

    private frame(pose: PhonePose) {
        this.pose = pose;
        if (!this.mode) return;
        const now = performance.now();
        this.frameAt = now;
        if (this.mode === 'sensors' && this.sensors.rotation) {
            this.scene.setCamera(this.sensorPosition, this.sensors.rotation, this.sensors.fov);
        }
        // The route and the place stay where they were last drawn rather than vanishing: close to a
        // plain wall or a stage there is little for the camera to recognise, and a destination that
        // blinks out every time a fix lapses is worse than one held still.
        const tracking = this.mode !== 'laptop' || this.followLaptop(now);
        if (tracking && this.mode === 'laptop' && this.view) {
            // The camera has just moved; `pose` is still where it was in the last frame
            pose = this.view;
            this.pose = pose;
        }
        const { alignment, target, grid } = this;
        const place = target?.viewerPosition;
        if (!alignment || !place) {
            if (now - this.statusAt > STATUS_MS) this.report(null, false);
            return;
        }

        let position: Vec3Tuple;
        let heading: number;
        if (tracking) {
            position = phoneToScene(alignment, pose.position);
            heading = phoneHeading(pose.forward, pose.up) + alignment.yaw;
            this.carried = { point: position, heading, at: now };
        } else if (this.carried && this.route.length) {
            // No fix to go on: carry the walk along the route at a walking pace, so the visitor
            // arrives by walking rather than waiting for the camera to recognise the place again.
            const walked = ((now - this.carried.at) / 1000) * CARRY_M_S * grid.unitsPerMetre;
            position = pointAhead(this.route, routeProgress(this.route, this.carried.point), walked);
            heading = this.carried.heading;
            this.carried = { point: position, heading, at: now };
            this.coasting = true;
        } else {
            if (now - this.statusAt > STATUS_MS) this.report(null, true);
            return;
        }
        const offRoute = this.route.length ? routeProgress(this.route, position).offRoute : Infinity;
        if (!this.arrived && offRoute > OFF_ROUTE_M * grid.unitsPerMetre && now - this.plannedAt > REPLAN_MS) {
            this.plannedAt = now;
            // Standing almost on the place, the router can come back empty; keep the way we had
            const found = simplifyRoute(grid.route(position, place)?.points ?? [], SMOOTH_M * grid.unitsPerMetre);
            if (found.length || !this.route.length) this.route = found;
        }
        if (!this.route.length) {
            this.scene.showRoute(alignment, [], place, place);
            if (now - this.statusAt > STATUS_MS) this.report(null, false);
            return;
        }

        const progress = routeProgress(this.route, position);
        const guidance = guide(this.route, progress, position, heading, grid.unitsPerMetre);
        if (guidance.kind === 'arrived' && !this.arrived) {
            this.arrived = guidance;
            navigator.vibrate?.(200);
        }
        const arrows = this.arrived
            ? []
            : arrowPoints(this.route, progress, ARROW_SPACING_M * grid.unitsPerMetre, ARROW_REACH_M * grid.unitsPerMetre)
                .map(([x, , z]): Vec3Tuple => [x, grid.floorY(x, z), z]);
        // Arriving clears the way there even with no fix to draw from: otherwise the last arrows
        // drawn stay frozen on the screen, which is exactly when the walk is over.
        if (tracking || this.arrived) {
            this.scene.showRoute(alignment, arrows, this.arrived ? place : this.route[this.route.length - 1], place);
        }
        if (now - this.statusAt > STATUS_MS) this.report(this.arrived ?? guidance, false, position, heading);
    }

    /** `at` and `facing` are given when the walk is being carried along the route without a fix. */
    private report(guidance: Guidance | null, lost: boolean, at?: Vec3Tuple, facing?: number) {
        this.statusAt = performance.now();
        const { alignment, pose } = this;
        const placed = at ?? (alignment && pose && !(lost && this.mode === 'laptop') ? phoneToScene(alignment, pose.position) : null);
        this.onStatus?.({
            guidance,
            lost,
            noRoute: Boolean(alignment && this.target && !lost && !this.route.length),
            position: placed,
            heading: facing ?? (alignment && pose ? phoneHeading(pose.forward, pose.up) + alignment.yaw : 0),
            // Once arrived the way there is walked: it leaves the map, and only the place stays
            route: this.arrived ? [] : this.route,
            coasting: this.coasting,
            fixRate: this.locating.rate,
            latencyMs: this.locating.roundTripMs
        });
    }

    destroy() {
        this.onStatus = null;
        this.onEnd = null;
        window.clearInterval(this.watchdog);
        this.sensors.stop();
        this.locating.stop();
        this.scene.destroy();
    }
}
