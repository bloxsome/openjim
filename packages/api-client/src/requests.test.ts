import { expect, it } from 'vitest';
import { bookingKey, RequestId } from './requests.js';

const ids = () => {
  let n = 0;
  return new RequestId(() => `id-${++n}`);
};
const nine = { typeId: 't', coachUserId: 'c', locationId: 'l', startsAt: '2030-01-01T09:00:00.000Z' };

it('takes only a clear answer for the end of a request that must not be done twice', () => {
  const after = (status: number, code?: string) => {
    const request = ids();
    const first = request.idFor();
    return [request.answered(status, code), request.idFor() !== first];
  };
  for (const [status, code] of [[201], [400, 'bad_request'], [402, 'payment_failed'], [409, 'conflict']] as const) expect(after(status, code)).toEqual([true, true]);
  for (const status of [0, 408, 500, 502]) expect(after(status)).toEqual([false, false]);
  expect(after(409, 'already_sent')).toEqual([true, false]);
});

const door = [[401, 'unauthorized'], [403, 'forbidden'], [429, 'rate_limited'], [400, 'validation_failed']] as const;

it.each(door)('keeps the id when a try without an answer is followed by %i %s, which says nothing about it', (status, code) => {
  for (const hear of [(r: RequestId) => r.answered(502), (r: RequestId) => r.answered(408), () => undefined /* the call failed, so nobody told it */]) {
    const request = ids();
    const first = request.idFor();
    hear(request);
    expect(request.idFor()).toBe(first);
    expect(request.answered(status, code)).toBe(false);
    expect(request.answered(status, code)).toBe(false);
    expect(request.idFor()).toBe(first);
    // The server has looked now.
    expect(request.answered(409, 'conflict')).toBe(true);
    expect(request.idFor()).not.toBe(first);
  }
});

it.each(door)('is in no doubt after %i %s to a first try', (status, code) => {
  const request = ids();
  request.idFor();
  expect(request.answered(status, code)).toBe(true);
});

it('never holds on to a person: another choice or starting over gives a new id, without the old doubt', () => {
  const request = ids();
  const first = request.idFor('a');
  request.answered(0);
  const second = request.idFor('b');
  expect(second).not.toBe(first);
  expect(request.answered(403)).toBe(true);
  request.answered(409, 'already_sent');
  request.startOver();
  expect(request.idFor('b')).not.toBe(second);
});

it('keeps the id of a booking until it has a clear answer or another time is chosen', () => {
  const request = ids();
  const first = request.idFor(bookingKey(nine));
  request.answered(0);
  request.answered(502);
  expect(request.idFor(bookingKey({ ...nine }))).toBe(first);
  const ten = bookingKey({ ...nine, startsAt: '2030-01-01T10:00:00.000Z' });
  const second = request.idFor(ten);
  expect(second).not.toBe(first);
  request.answered(402);
  expect(request.idFor(ten)).not.toBe(second);
});

it('keeps the id when an earlier try went through with other details, however often it is sent', () => {
  for (const what of ['', bookingKey(nine)]) {
    const request = ids();
    const first = request.idFor(what);
    request.answered(0);
    request.answered(409, 'already_sent');
    expect(request.idFor(what)).toBe(first);
    request.answered(409, 'already_sent');
    expect(request.idFor(what)).toBe(first);
  }
});

it('takes a booking with another payment, name or email for the same one, and one for someone else for another', () => {
  const corrected = { ...nine, payment: { type: 'plan' }, email: 'mia@example.com', firstName: 'Mia' };
  expect(bookingKey(corrected)).toBe(bookingKey(nine));
  expect(bookingKey({ ...nine, personId: 'p' })).not.toBe(bookingKey(nine));
});
