import { PoseFilter } from './poseFilter';
import type { CameraPose } from './poseFilter';

/**
 * Where the position finder is reached.
 *
 * On this computer the page talks to it directly. On a phone the page is served over https, which
 * may not open a plain ws:// socket, so it goes through the server the page came from (see
 * vite.phone.config.ts) and the finder stays bound to the computer it runs on.
 *
 * A page hosted elsewhere, such as the one on Render, has no finder behind it: the finder runs on a
 * computer in the building, reached through a tunnel. Set VITE_LOCATE_URL to that tunnel's address
 * when building, e.g. wss://auditorium.ngrok-free.app. It is a build setting on purpose: a page that
 * took this address from its own link could be made to send someone's camera pictures anywhere.
 */
const TUNNEL = (import.meta.env.VITE_LOCATE_URL as string | undefined)?.trim();

function server(): string {
    if (TUNNEL) return TUNNEL.replace(/\/$/, '');
    const { protocol, hostname, host } = window.location;
    return protocol === 'https:' ? `wss://${host}/locate` : `ws://${hostname || '127.0.0.1'}:8765/`;
}
/** Said when the finder cannot be reached, in the words that fit how this page was built. */
export const OFFLINE = TUNNEL
    ? 'The position finder in the building is not reachable. It is started by the people who run this space; please try again later.'
    : 'The position finder is not running. Run "npm run locate" in frontend/namma-space, then try again.';

/** Pictures are sent this wide; the server works at the same width. */
const PICTURE_WIDTH = 960;
/**
 * The gap left after an answer before the next picture goes out.
 *
 * While the camera is known, pictures go out as fast as the server will answer: following a picture
 * from the one before is quick, and every answer shortens how far the model has to predict.
 *
 * While it is not, they go out more slowly on purpose. Finding the camera from nothing takes the
 * server about a second on a thread of its own, and burying it under pictures it can only follow,
 * not search, takes that thread's processor away and makes it slower to find anything at all.
 */
const TRACKING_INTERVAL_MS = 16;
const SEARCHING_INTERVAL_MS = 70;
/** No answer for this long and the camera counts as not known, for choosing the interval above. */
const TRACKING_MS = 400;

export type { CameraPose };

/**
 * Tracking for laptops, which have no motion sensors: pipeline/locate/server.py on the same computer
 * compares the webcam picture with the photos the scene was made from. Needs no start point.
 */
export class CameraLocating {
    pose: CameraPose | null = null;
    /** When `pose` was found, in performance.now() time. */
    foundAt = -Infinity;
    /** Called once when the server goes away. */
    onClosed: (() => void) | null = null;
    /** Carries the fixes forward so there is a pose for every drawn frame. */
    readonly filter: PoseFilter;
    /** How long the last answer took, start to finish, in milliseconds. */
    roundTripMs = 0;
    /** Fixes a second, averaged over recent answers. */
    rate = 0;
    private readonly video: HTMLVideoElement;
    private readonly picture = document.createElement('canvas');
    private socket: WebSocket | null = null;
    private stream: MediaStream | null = null;
    private stopped = false;
    private timer = 0;
    /** When the picture now awaiting an answer was taken, in performance.now() time. */
    private takenAt = 0;
    private answeredAt = 0;
    /** On a phone, open the camera that points the way the person walks. */
    private readonly preferRear: boolean;

    constructor(video: HTMLVideoElement, unitsPerMetre = 1, preferRear = false) {
        this.video = video;
        this.preferRear = preferRear;
        this.filter = new PoseFilter(unitsPerMetre);
    }

    async start(sceneId: string): Promise<void> {
        await this.connect(sceneId);
        await this.openCamera();
        this.send();
    }

    private connect(sceneId: string): Promise<void> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(`${server()}?${new URLSearchParams({ scene: sceneId })}`);
            this.socket = socket;
            let ready = false;
            socket.onclose = () => {
                if (ready && !this.stopped) this.onClosed?.();
                reject(new Error(OFFLINE));
            };
            socket.onmessage = ({ data }) => {
                const message = JSON.parse(data) as { ready?: boolean; pose?: CameraPose | null };
                if (message.ready === false) {
                    reject(new Error('This space has no position map yet. Make one with pipeline/locate/build_map.py, then try again.'));
                } else if (message.ready) {
                    ready = true;
                    resolve();
                } else {
                    const now = performance.now();
                    this.roundTripMs = now - this.takenAt;
                    if (this.answeredAt) this.rate = this.rate * 0.8 + (1000 / Math.max(1, now - this.answeredAt)) * 0.2;
                    this.answeredAt = now;
                    if (message.pose) {
                        this.pose = message.pose;
                        this.foundAt = now;
                        // Dated when the picture was taken, not now, so the model corrects the present
                        this.filter.measure(message.pose, this.takenAt / 1000, now / 1000);
                    }
                    this.timer = window.setTimeout(() => this.send(), this.interval());
                }
            };
        });
    }

    /** Opens a camera: the given one, or the browser's default. */
    async openCamera(deviceId?: string): Promise<void> {
        let stream: MediaStream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                    ...(this.preferRear && !deviceId && { facingMode: { ideal: 'environment' } }),
                    ...(deviceId && { deviceId: { exact: deviceId } })
                }
            });
        } catch (reason) {
            throw new Error(reason instanceof DOMException && reason.name === 'NotAllowedError'
                ? 'Camera access is off. Allow the camera for this site in the browser settings, then try again.'
                : 'The camera could not be opened. Close other apps that use it, then try again.');
        }
        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = stream;
        // Another camera sees from somewhere else, so nothing learned about the old one still holds
        this.filter.reset();
        this.pose = null;
        this.foundAt = -Infinity;
        if (this.stopped) {
            this.stop();
            return;
        }
        this.video.srcObject = stream;
        await this.video.play();
    }

    /** Cameras to choose from. Their names are only known once one has been opened. */
    static async cameras(): Promise<MediaDeviceInfo[]> {
        return (await navigator.mediaDevices.enumerateDevices()).filter(({ kind }) => kind === 'videoinput');
    }

    /** How long to wait before the next picture: see the two intervals above. */
    private interval(): number {
        return performance.now() - this.foundAt < TRACKING_MS ? TRACKING_INTERVAL_MS : SEARCHING_INTERVAL_MS;
    }

    /** Sends one picture. The next follows when this one is answered, so none pile up. */
    private send() {
        const { video, picture, socket } = this;
        if (this.stopped || socket?.readyState !== WebSocket.OPEN) return;
        const retry = () => {
            this.timer = window.setTimeout(() => this.send(), this.interval());
        };
        if (!video.videoWidth || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
            retry();
            return;
        }
        picture.width = PICTURE_WIDTH;
        picture.height = Math.round((PICTURE_WIDTH * video.videoHeight) / video.videoWidth);
        picture.getContext('2d')!.drawImage(video, 0, 0, picture.width, picture.height);
        // The moment this picture shows, which is what its answer will describe
        this.takenAt = performance.now();
        picture.toBlob((blob) => {
            if (blob && socket.readyState === WebSocket.OPEN) socket.send(blob);
            else if (!this.stopped) retry();
        }, 'image/jpeg', 0.8);
    }

    /** Vertical field of view of the video as cropped to fill the screen. */
    get fov(): number {
        const { videoWidth, videoHeight, clientWidth, clientHeight } = this.video;
        if (!this.pose || !videoWidth || !clientWidth || !clientHeight) return 45;
        const focal = videoWidth / 2 / Math.tan((this.pose.fov * Math.PI) / 360);
        const visibleHeight = Math.min(videoHeight, (videoWidth * clientHeight) / clientWidth);
        return (Math.atan(visibleHeight / 2 / focal) * 360) / Math.PI;
    }

    stop() {
        this.stopped = true;
        window.clearTimeout(this.timer);
        this.socket?.close();
        this.stream?.getTracks().forEach((track) => track.stop());
        this.video.srcObject = null;
    }
}
