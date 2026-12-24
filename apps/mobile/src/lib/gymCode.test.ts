import { expect, it } from 'vitest';
import { gymCodeFrom } from './gymCode';

it.each([
  [' Iron-Temple ', 'iron-temple'],
  ['https://gym.example/join/iron-temple', 'iron-temple'],
  ['https://gym.example/join/Iron-Temple/?ref=a/b#top', 'iron-temple'],
  ['gym.example/join/iron-temple', 'iron-temple'],
  ['openjim://join/iron-temple', 'iron-temple'],
  ['https://gym.example/iron-temple/join', 'iron-temple'],
  ['https://gym.example/iron-temple', 'iron-temple'],
  ['https://gym.example/join/bj%C3%B6rk', 'björk'],
  // Not a valid escape: looked up as it is, instead of failing.
  ['https://gym.example/join/100%', '100%'],
  ['https://gym.example/', ''],
  ['', ''],
])('reads the gym code from %j', (typed, code) => expect(gymCodeFrom(typed)).toBe(code));
