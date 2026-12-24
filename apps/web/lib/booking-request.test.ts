import { expect, it } from 'vitest';
import { BookingRequest } from './booking-request';

const nine = { typeId: 't', coachUserId: 'c', locationId: 'l', startsAt: '2030-01-01T09:00:00.000Z' };

it('keeps the id of a booking until it has a clear answer or another time is chosen', () => {
  const request = new BookingRequest();
  const first = request.idFor(nine);
  request.answered(0);
  request.answered(502);
  expect(request.idFor({ ...nine })).toBe(first);
  const ten = request.idFor({ ...nine, startsAt: '2030-01-01T10:00:00.000Z' });
  expect(ten).not.toBe(first);
  request.answered(402);
  expect(request.idFor({ ...nine, startsAt: '2030-01-01T10:00:00.000Z' })).not.toBe(ten);
});
