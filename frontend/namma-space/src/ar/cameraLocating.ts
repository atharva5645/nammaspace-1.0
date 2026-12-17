import type { Vec3Tuple } from '../types/scene';

const SERVER = 'ws://127.0.0.1:8765/';
/** Pictures are sent this wide; the server works at the same width. */
const PICTURE_WIDTH = 960;
const MIN_INTERVAL_MS = 80;

export type CameraPose = {
    /** Camera position and directions in scene world space. */
    position: Vec3Tuple;
    forward: Vec3Tuple;
    up: Vec3Tuple;
    /** Horizontal field of view in degrees. */
    fov: number;
};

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
    private readonly video: HTMLVideoElement;
    private readonly picture = document.createElement('canvas');
    private socket: WebSocket | null = null;
    private stream: MediaStream | null = null;
    private stopped = false;
    private timer = 0;

    constructor(video: HTMLVideoElement) {
        this.video = video;
    }

    async start(sceneId: string): Promise<void> {
        await this.connect(sceneId);
        await this.openCamera();
        this.send();
    }

    private connect(sceneId: string): Promise<void> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(`${SERVER}?${new URLSearchParams({ scene: sceneId })}`);
            this.socket = socket;
            let ready = false;
            socket.onclose = () => {
                if (ready && !this.stopped) this.onClosed?.();
                reject(new Error('The position finder is not running. Run "npm run locate" in frontend/namma-space, then try again.'));
            };
            socket.onmessage = ({ data }) => {
                const message = JSON.parse(data) as { ready?: boolean; pose?: CameraPose | null };
                if (message.ready === false) {
                    reject(new Error('This space has no position map yet. Make one with pipeline/locate/build_map.py, then try again.'));
                } else if (message.ready) {
                    ready = true;
                    resolve();
                } else {
                    if (message.pose) {
                        this.pose = message.pose;
                        this.foundAt = performance.now();
                    }
                    this.timer = window.setTimeout(() => this.send(), MIN_INTERVAL_MS);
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
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, ...(deviceId && { deviceId: { exact: deviceId } }) }
            });
        } catch (reason) {
            throw new Error(reason instanceof DOMException && reason.name === 'NotAllowedError'
                ? 'Camera access is off. Allow the camera for this site in the browser settings, then try again.'
                : 'The camera could not be opened. Close other apps that use it, then try again.');
        }
        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = stream;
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

    /** Sends one picture. The next follows when this one is answered, so none pile up. */
    private send() {
        const { video, picture, socket } = this;
        if (this.stopped || socket?.readyState !== WebSocket.OPEN) return;
        const retry = () => {
            this.timer = window.setTimeout(() => this.send(), MIN_INTERVAL_MS);
        };
        if (!video.videoWidth || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
            retry();
            return;
        }
        picture.width = PICTURE_WIDTH;
        picture.height = Math.round((PICTURE_WIDTH * video.videoHeight) / video.videoWidth);
        picture.getContext('2d')!.drawImage(video, 0, 0, picture.width, picture.height);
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
