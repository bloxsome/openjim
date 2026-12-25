/// <reference lib="dom" />
import { newReadings } from './reading.js';

interface Detector {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}
type DetectorClass = { new (options: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> };

const FORMATS = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'upc_e'];
const LOOK_EVERY_MS = 200;
/** Enough detail for a phone held up to a tablet, and little enough to search several times a second. */
const FRAME_WIDTH = 640;

/** The formats the browser's own detector reads: none where it has no detector, which TypeScript's DOM types leave out. */
async function detectorWithFormats(): Promise<{ BarcodeDetector?: DetectorClass; supported: string[] }> {
  const { BarcodeDetector } = window as unknown as { BarcodeDetector?: DetectorClass };
  const supported: string[] = BarcodeDetector ? await BarcodeDetector.getSupportedFormats().catch(() => []) : [];
  return { BarcodeDetector, supported };
}

/** Whether the camera can read the bar codes on products in this browser. A QR code it can read in any. */
export async function cameraReadsBarcodes(): Promise<boolean> {
  return (await detectorWithFormats()).supported.includes('ean_13');
}

/** Reads with the browser's own detector where there is one, which also knows bar codes, and otherwise with a QR decoder in JavaScript. */
async function frameReader(): Promise<(video: HTMLVideoElement) => Promise<string | undefined>> {
  const { BarcodeDetector, supported } = await detectorWithFormats();
  if (BarcodeDetector && supported.includes('qr_code')) {
    const detector = new BarcodeDetector({ formats: FORMATS.filter((f) => supported.includes(f)) });
    return async (video) => (await detector.detect(video).catch(() => []))[0]?.rawValue;
  }
  const { readQr } = await import('./scan.js');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (video) => {
    const scale = Math.min(1, FRAME_WIDTH / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return readQr(context.getImageData(0, 0, canvas.width, canvas.height));
  };
}

const problems: Record<string, string> = {
  NotAllowedError: 'The browser may not use the camera. Allow it in the browser’s settings for this page, then reload.',
  NotFoundError: 'This device has no camera.',
};

/**
 * Shows a browser's camera in a video element and reads the codes it sees,
 * while `isActive`. Without a picture, `onProblem` gets a line that says why.
 * Returns what turns the camera off.
 */
export function readFromCamera({
  video,
  facing,
  isActive,
  onRead,
  onProblem,
}: {
  video: () => HTMLVideoElement | null;
  facing: 'user' | 'environment';
  isActive: () => boolean;
  onRead: (value: string) => void;
  onProblem: (message: string) => void;
}): () => void {
  let stopped = false;
  let stream: MediaStream | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = async () => {
    if (!navigator.mediaDevices) return onProblem('The camera works only when this page is opened over https.');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 } } });
    } catch (err) {
      const known = err instanceof Error ? problems[err.name] : undefined;
      if (!stopped) onProblem(known ?? 'The camera could not be started. Another app may be using it.');
      return;
    }
    const element = video();
    if (stopped || !element) return stream.getTracks().forEach((t) => t.stop());
    element.srcObject = stream;
    await element.play().catch(() => {});
    const read = await frameReader();
    const isNew = newReadings();
    const look = async () => {
      if (stopped) return;
      if (isActive() && element.videoWidth > 0) {
        const value = await read(element);
        if (value && !stopped && isActive() && isNew(value)) onRead(value);
      }
      timer = setTimeout(() => void look(), LOOK_EVERY_MS);
    };
    void look();
  };
  void start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
  };
}
