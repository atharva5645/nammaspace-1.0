import { deviceQuaternion, StepDetector } from './arMath';

/** Field of view along the long side of a phone's main camera while it films. Browsers do not report it. */
const LONG_SIDE_FOV = 63;

type AskForPermission = { requestPermission?: () => Promise<'granted' | 'denied'> };

/** iPhones only answer this when it is called directly in a tap, before anything is awaited. */
function askForSensors(): Promise<boolean> {
    const asks = [window.DeviceOrientationEvent, window.DeviceMotionEvent]
        .map((type) => (type as unknown as AskForPermission | undefined)?.requestPermission?.());
    return Promise.all(asks).then((answers) => answers.every((answer) => !answer || answer === 'granted'), () => false);
}

/**
 * Tracking for phones without WebXR, which includes every iPhone: live camera picture, direction from
 * the gyroscope, and movement from counted steps. Direction is good, position is an estimate.
 */
export class SensorTracking {
    /** Camera rotation as x, y, z, w, or null until the first sensor reading. */
    rotation: [number, number, number, number] | null = null;
    private readonly video: HTMLVideoElement;
    private readonly onSteps: (count: number) => void;
    private readonly steps = new StepDetector();
    private readonly abort = new AbortController();
    private stream: MediaStream | null = null;
    private wakeLock: WakeLockSentinel | null = null;

    constructor(video: HTMLVideoElement, onSteps: (count: number) => void) {
        this.video = video;
        this.onSteps = onSteps;
    }

    /** Call directly in a tap handler. */
    async start(): Promise<void> {
        const sensorsAllowed = askForSensors();
        if (!await sensorsAllowed) {
            throw new Error('Motion access is off, so the phone cannot tell where it points. Close this tab, open the page again and choose Allow.');
        }
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
            });
        } catch (reason) {
            throw new Error(reason instanceof DOMException && reason.name === 'NotAllowedError'
                ? 'Camera access is off. Allow the camera for this site in the browser settings, then try again.'
                : 'The camera could not be opened. Close other apps that use it, then try again.');
        }
        if (this.abort.signal.aborted) {
            this.stop();
            return;
        }
        this.video.srcObject = this.stream;
        await this.video.play();

        const { signal } = this.abort;
        window.addEventListener('deviceorientation', (event) => {
            if (event.alpha === null || event.beta === null || event.gamma === null) return;
            this.rotation = deviceQuaternion(event.alpha, event.beta, event.gamma, window.screen.orientation?.angle ?? 0);
        }, { signal });
        window.addEventListener('devicemotion', (event) => {
            const a = event.accelerationIncludingGravity;
            if (a?.x == null || a.y == null || a.z == null) return;
            const count = this.steps.add(Math.hypot(a.x, a.y, a.z), event.timeStamp);
            if (count) this.onSteps(count);
        }, { signal });

        const keepAwake = () => {
            if (document.visibilityState !== 'visible') return;
            navigator.wakeLock?.request('screen').then((lock) => {
                if (signal.aborted) lock.release();
                else this.wakeLock = lock;
            }, () => { /* Low battery mode refuses; the screen then dims as usual */ });
        };
        document.addEventListener('visibilitychange', keepAwake, { signal });
        keepAwake();
    }

    /** Vertical field of view of the camera picture as cropped to fill the screen. */
    get fov(): number {
        const { videoWidth, videoHeight, clientWidth, clientHeight } = this.video;
        if (!videoWidth || !clientWidth || !clientHeight) return 60;
        const focal = Math.max(videoWidth, videoHeight) / 2 / Math.tan((LONG_SIDE_FOV * Math.PI) / 360);
        const visibleHeight = Math.min(videoHeight, (videoWidth * clientHeight) / clientWidth);
        return (Math.atan(visibleHeight / 2 / focal) * 360) / Math.PI;
    }

    stop() {
        this.abort.abort();
        this.stream?.getTracks().forEach((track) => track.stop());
        this.wakeLock?.release().catch(() => { /* Already released */ });
        this.video.srcObject = null;
    }
}
