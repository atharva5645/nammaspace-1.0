import type { Vec3Tuple } from '../types/scene';

/**
 * Turns late, uneven position fixes into a camera pose for every drawn frame.
 *
 * The position finder answers a handful of times a second, and each answer describes where the
 * camera was when the picture was taken, not where it is by the time the answer arrives. Drawing
 * those answers directly gives a view that lags, steps and blinks out whenever one is missed.
 *
 * So the camera is modelled instead: position and velocity, heading and turn rate, carried forward
 * at screen rate. A fix corrects the model rather than replacing it, and is first carried forward
 * over its own age, so it corrects where the camera is now. With nothing arriving the model coasts,
 * which bridges a missed fix without the view moving at all.
 */

export type CameraPose = {
    position: Vec3Tuple;
    forward: Vec3Tuple;
    up: Vec3Tuple;
    fov: number;
};

/** Faster than this is not someone walking, so it is a jump to somewhere else. */
const MAX_SPEED = 3.5;
/** Likewise for turning, in radians a second. */
const MAX_TURN = 4.5;
/** A fix this far from the model is only believed once a second one agrees with it. */
const JUMP_M = 1.2;
/** Two fixes further apart in time than this say nothing about velocity. */
const MAX_GAP_S = 0.6;
/** Never predict further ahead than this, however old the last fix is. */
const MAX_PREDICT_S = 0.25;
/** With nothing arriving for this long, stop coasting and hold still. */
const COAST_S = 0.45;
/** And after this long, the camera is lost. */
const LOST_S = 2.0;
/** How much of the gap to the fix to take at once, and how much of it to believe is movement. */
const POSITION_GAIN = 0.45;
const VELOCITY_GAIN = 0.2;
const ANGLE_GAIN = 0.55;
const TURN_GAIN = 0.25;

const add = (a: Vec3Tuple, b: Vec3Tuple, scale = 1): Vec3Tuple =>
    [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale];
const sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3Tuple, b: Vec3Tuple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3Tuple) => Math.hypot(a[0], a[1], a[2]);
const scaled = (a: Vec3Tuple, by: number): Vec3Tuple => [a[0] * by, a[1] * by, a[2] * by];

function unit(a: Vec3Tuple): Vec3Tuple {
    const size = length(a);
    return size > 1e-9 ? scaled(a, 1 / size) : [0, 0, 1];
}

function cross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Turns `v` about `axis` by `angle`, with axis a unit vector (Rodrigues' formula). */
function turnAbout(v: Vec3Tuple, axis: Vec3Tuple, angle: number): Vec3Tuple {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return add(add(scaled(v, cos), cross(axis, v), sin), scaled(axis, dot(axis, v) * (1 - cos)));
}

/** The turn from one direction to another, as an axis and an angle. */
function turnBetween(from: Vec3Tuple, to: Vec3Tuple): { axis: Vec3Tuple; angle: number } {
    const axis = cross(from, to);
    const size = length(axis);
    const angle = Math.atan2(size, dot(from, to));
    return size > 1e-9 ? { axis: scaled(axis, 1 / size), angle } : { axis: [0, 1, 0], angle: 0 };
}

/** Keeps `up` square to `forward`, which rounding slowly spoils. */
function square(forward: Vec3Tuple, up: Vec3Tuple): Vec3Tuple {
    const straightened = sub(up, scaled(forward, dot(up, forward)));
    return length(straightened) > 1e-6 ? unit(straightened) : unit(cross(cross(forward, [0, 1, 0]), forward));
}

export type FilteredPose = {
    pose: CameraPose;
    /** Seconds since the last fix was folded in. */
    age: number;
    /** True while the model is running on prediction alone. */
    coasting: boolean;
};

export class PoseFilter {
    private position: Vec3Tuple = [0, 0, 0];
    private velocity: Vec3Tuple = [0, 0, 0];
    private forward: Vec3Tuple = [0, 0, 1];
    private up: Vec3Tuple = [0, 1, 0];
    private axis: Vec3Tuple = [0, 1, 0];
    private turnRate = 0;
    private fov = 60;
    /** When the model's state is dated, in seconds. */
    private at = 0;
    private measuredAt = -Infinity;
    private started = false;
    /** A fix too far away to believe, kept in case the next one agrees with it. */
    private doubted: { pose: CameraPose; at: number } | null = null;
    /** Metres per scene unit, so speed limits mean the same in any scene. */
    private readonly unitsPerMetre: number;

    constructor(unitsPerMetre = 1) {
        this.unitsPerMetre = unitsPerMetre || 1;
    }

    reset(): void {
        this.started = false;
        this.measuredAt = -Infinity;
        this.velocity = [0, 0, 0];
        this.turnRate = 0;
        this.doubted = null;
    }

    private adopt(pose: CameraPose, when: number): void {
        this.position = pose.position;
        this.forward = unit(pose.forward);
        this.up = square(this.forward, unit(pose.up));
        this.velocity = [0, 0, 0];
        this.turnRate = 0;
        this.fov = pose.fov;
        this.at = when;
        this.measuredAt = when;
        this.started = true;
        this.doubted = null;
    }

    /** Carries the model forward to `when` without changing what it believes. */
    private predictTo(when: number): void {
        const step = when - this.at;
        if (step <= 0) return;
        // Past the coasting window the camera is held still rather than drifting on a stale velocity
        const moving = Math.min(step, Math.max(0, COAST_S - (this.at - this.measuredAt)));
        if (moving > 0) {
            this.position = add(this.position, this.velocity, moving);
            if (this.turnRate !== 0) {
                const angle = this.turnRate * moving;
                this.forward = unit(turnAbout(this.forward, this.axis, angle));
                this.up = square(this.forward, turnAbout(this.up, this.axis, angle));
            }
        }
        this.at = when;
    }

    /**
     * Folds in where the position finder says the camera was at `capturedAt`. Both times are in
     * seconds on the same clock as `sample`.
     */
    measure(pose: CameraPose, capturedAt: number, now: number): void {
        if (!this.started) {
            this.adopt(pose, capturedAt);
            this.predictTo(now);
            return;
        }
        // Answers can overtake each other; one older than what the model already holds adds nothing
        if (capturedAt <= this.measuredAt) return;

        const gap = capturedAt - this.measuredAt;
        this.predictTo(capturedAt);

        const drift = sub(pose.position, this.position);
        const far = length(drift) / this.unitsPerMetre;
        if (far > JUMP_M) {
            // Either the model is wrong or this fix is. Believe it once a second fix lands near it.
            const near = this.doubted && length(sub(pose.position, this.doubted.pose.position)) / this.unitsPerMetre
                < JUMP_M * 0.5 + MAX_SPEED * (capturedAt - this.doubted.at);
            if (!near) {
                this.doubted = { pose, at: capturedAt };
                this.predictTo(now);
                return;
            }
            this.adopt(pose, capturedAt);
            this.predictTo(now);
            return;
        }
        this.doubted = null;

        this.position = add(this.position, drift, POSITION_GAIN);
        if (gap > 1e-3 && gap < MAX_GAP_S) {
            const correction = scaled(drift, VELOCITY_GAIN / gap);
            const speed = length(add(this.velocity, correction)) / this.unitsPerMetre;
            this.velocity = speed > MAX_SPEED
                ? scaled(unit(add(this.velocity, correction)), MAX_SPEED * this.unitsPerMetre)
                : add(this.velocity, correction);
        }

        const measuredForward = unit(pose.forward);
        const { axis, angle } = turnBetween(this.forward, measuredForward);
        if (angle > 1e-6) {
            this.forward = unit(turnAbout(this.forward, axis, angle * ANGLE_GAIN));
            if (gap > 1e-3 && gap < MAX_GAP_S) {
                this.axis = axis;
                this.turnRate = Math.max(-MAX_TURN, Math.min(MAX_TURN,
                    this.turnRate * (1 - TURN_GAIN) + (angle / gap) * TURN_GAIN));
            }
        }
        this.up = square(this.forward, unit(
            turnAbout(this.up, axis, angle * ANGLE_GAIN)
        ));
        // The field of view settles early and never changes afterwards, so it is only nudged
        this.fov += (pose.fov - this.fov) * 0.25;
        this.measuredAt = capturedAt;
        this.predictTo(now);
    }

    /** The pose to draw at `now`, or null while the camera has not been found or is long gone. */
    sample(now: number): FilteredPose | null {
        if (!this.started) return null;
        const age = now - this.measuredAt;
        if (age > LOST_S) return null;
        this.predictTo(Math.min(now, this.measuredAt + MAX_PREDICT_S));
        this.at = now;
        return {
            pose: { position: this.position, forward: this.forward, up: this.up, fov: this.fov },
            age,
            coasting: age > COAST_S
        };
    }
}
