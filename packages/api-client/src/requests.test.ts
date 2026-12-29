import { expect, it } from 'vitest';
import { bookingKey, isOver, RequestId } from './requests.js';

const ids = () => {
  let n = 0;
  return new RequestId(() => `id-${++n}`);
};
const nine = { typeId: 't', coachUserId: 'c', locationId: 'l', startsAt: '2030-01-01T09:00:00.000Z' };

it('takes only a clear answer for the end of a request that must not be done twice', () => {
  expect([isOver(201), isOver(402, 'payment_failed'), isOver(409, 'conflict')]).toEqual([true, true, true]);
  expect([isOver(0, 'network'), isOver(502, 'http_error'), isOver(409, 'already_sent')]).toEqual([false, false, false]);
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
