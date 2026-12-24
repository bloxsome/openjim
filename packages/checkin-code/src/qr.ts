import encodeQR from 'qr';

/** The squares of a QR code, row by row, true where dark, with a light margin of two. Scanners want four: draw it on something light. */
export const qrSquares = (text: string): boolean[][] => encodeQR(text, 'raw', { ecc: 'medium', border: 2 });
