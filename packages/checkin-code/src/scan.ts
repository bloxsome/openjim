import decodeQR from 'qr/decode.js';

/** The text of a QR code in an RGBA image, or undefined if there is none to be read. */
export function readQr(image: { width: number; height: number; data: Uint8ClampedArray }): string | undefined {
  try {
    return decodeQR(image);
  } catch {
    // The decoder throws when it finds no code, which is most frames of a camera.
    return undefined;
  }
}
