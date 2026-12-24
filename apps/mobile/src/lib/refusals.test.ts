import { expect, it } from 'vitest';
import { canBookAnyway, canCheckInAnyway, checkinNews } from './refusals';

it('offers to set aside the gym’s rules, not facts', () => {
  const codes = ['not_booked', 'waiver_required', 'past_due', 'session_started', 'session_canceled', 'already_booked', 'forbidden', 'network', 'toString'];
  expect(codes.filter(canCheckInAnyway)).toEqual(['not_booked', 'waiver_required', 'past_due']);
  expect(codes.filter(canBookAnyway)).toEqual(['waiver_required', 'past_due', 'session_started']);
});

it('says who is in, whether they were before, and what was let pass', () => {
  expect(checkinNews('Alice', 'Yoga', { checkin: { problems: [] }, repeated: false })).toBe('Alice is checked in to Yoga.');
  expect(checkinNews('Alice', 'Yoga', { checkin: { problems: [] }, repeated: true })).toBe('Alice was already checked in to Yoga.');
  expect(checkinNews('Alice', 'open gym', { checkin: { problems: ['past_due', 'waiver_required'] }, repeated: false })).toBe(
    'Alice is checked in to open gym. Worth a word: payment past due, waiver not signed.',
  );
});
