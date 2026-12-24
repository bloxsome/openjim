import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isGenuine, memberCode, readMemberCode, stepAt, STEP_SECONDS } from './index.js';
import { qrSquares } from './qr.js';
import { readQr } from './scan.js';
import { hmacSha256, sha256 } from './sha256.js';

describe('sha256 and hmac', () => {
  it('agree with Node for every length around the block boundaries, and for long input', () => {
    for (const length of [...Array(200).keys(), 1000, 70_000]) {
      const message = randomBytes(length);
      expect(Buffer.from(sha256(message)).toString('hex')).toBe(createHash('sha256').update(message).digest('hex'));
    }
    for (const length of [0, 20, 32, 64, 65, 200]) {
      const [key, message] = [randomBytes(length), randomBytes(length * 3)];
      expect(Buffer.from(hmacSha256(key, message)).toString('hex')).toBe(createHmac('sha256', key).update(message).digest('hex'));
    }
  });
});

describe('member codes', () => {
  const credential = { id: randomUUID(), secret: randomBytes(32).toString('hex') };
  const now = Date.now();

  it('say which credential and time step they are for, in either letter case', () => {
    const code = memberCode(credential, now);
    expect(code).toMatch(/^OJ1[0-9A-HJKMNP-TV-Z]{48}$/);
    for (const scanned of [code, ` ${code.toLowerCase()}\n`]) {
      const read = readMemberCode(scanned)!;
      expect(read).toEqual({ credentialId: credential.id, step: stepAt(now), code });
      expect(isGenuine(read, credential)).toBe(true);
    }
    expect(memberCode(credential, now + STEP_SECONDS * 1000)).not.toBe(code);
  });

  it('do not pass with another secret, another person or another time', () => {
    const read = readMemberCode(memberCode(credential, now))!;
    expect(isGenuine(read, { ...credential, secret: randomBytes(32).toString('hex') })).toBe(false);
    expect(isGenuine(read, { ...credential, id: randomUUID() })).toBe(false);
    expect(isGenuine({ ...read, step: read.step + 1 }, credential)).toBe(false);
  });

  it('are not found in other text', () => {
    const code = memberCode(credential, now);
    for (const other of ['', '12345678', 'https://gym.example/check-in', code.slice(0, -1), `${code}0`, code.replace(/.$/, 'U')]) {
      expect(readMemberCode(other)).toBeUndefined();
    }
  });
});

it('a drawn code is read back from an image', () => {
  const text = memberCode({ id: randomUUID(), secret: randomBytes(32).toString('hex') }, Date.now());
  const squares = qrSquares(text);
  const [scale, margin] = [5, 10];
  const size = squares.length * scale + margin * 2;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  squares.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) {
        const start = ((margin + y * scale + dy) * size + margin + x * scale) * 4;
        for (let i = 0; i < scale; i++) data.set([0, 0, 0], start + i * 4);
      }
    }),
  );
  expect(readQr({ width: size, height: size, data })).toBe(text);
  expect(readQr({ width: size, height: size, data: data.fill(255) })).toBeUndefined();
});
