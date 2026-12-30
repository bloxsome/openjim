import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShift } from './shift.js';
import type { Outlook } from './worker.js';

const MINUTE = 60_000;
beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-03-02T09:00:00Z') }));
afterEach(() => void vi.useRealTimers());

function setup(outlook: () => Outlook = () => ({ busy: false })) {
  const settle = vi.fn(async () => outlook());
  const stop = vi.fn(async (): Promise<void> => {});
  const start = vi.fn(async () => ({ settle, stop }));
  const shift = createShift({ start, log: { info: () => {}, error: () => {} } });
  /** Minutes until the run ended, and from then until it wants to be called again. */
  const run = async () => {
    const began = Date.now();
    let ended = 0;
    const next = shift.run().then((at) => ((ended = Date.now()), at));
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    return { took: (ended - began) / MINUTE, rest: ((await next).getTime() - ended) / MINUTE };
  };
  return { shift, run, start, settle, stop };
}

describe('shift', () => {
  it('rests as soon as nothing is left, but not for longer than half an hour', async () => {
    const { run, start, stop } = setup();
    const { took, rest } = await run();
    expect(took).toBeLessThan(0.1);
    expect(rest).toBe(30);
    expect([start.mock.calls.length, stop.mock.calls.length]).toEqual([1, 1]);
    await run();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('is back when the next thing falls due, or at once if it is due already', async () => {
    expect((await setup(() => ({ busy: false, nextAt: new Date(Date.now() + 5 * MINUTE) })).run()).rest).toBe(5);
    expect((await setup(() => ({ busy: false, nextAt: new Date(Date.now() - 5000) })).run()).rest).toBe(0);
  });

  it('stays while somebody uses the server, and a minute longer', async () => {
    const { shift, run, settle } = setup();
    shift.touch();
    setTimeout(() => shift.touch(), 0.5 * MINUTE);
    const { took } = await run();
    expect(took).toBeGreaterThanOrEqual(1.5);
    expect(took).toBeLessThan(1.6);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('goes on while there is work, and keeps the worker when it has to be called again', async () => {
    let busy = true;
    const { run, start, stop } = setup(() => ({ busy }));
    expect(await run()).toEqual({ took: 10, rest: 0 });
    expect(stop).not.toHaveBeenCalled();
    busy = false;
    expect((await run()).rest).toBe(30);
    expect([start.mock.calls.length, stop.mock.calls.length]).toEqual([1, 1]);
  });

  it('misses nobody who comes while it asks or stops', async () => {
    const asking = setup();
    asking.settle.mockImplementationOnce(async () => (asking.shift.touch(), { busy: false }));
    expect((await asking.run()).took).toBeGreaterThan(1);
    const stopping = setup();
    stopping.stop.mockImplementationOnce(async () => stopping.shift.touch());
    expect((await stopping.run()).rest).toBe(0);
  });

  it('can be stopped from outside', async () => {
    const { shift, stop } = setup(() => ({ busy: true }));
    const running = shift.run();
    await vi.advanceTimersByTimeAsync(5000);
    await shift.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await running;
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
