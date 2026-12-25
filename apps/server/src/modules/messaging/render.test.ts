import { describe, expect, it } from 'vitest';
import { COMMON_FIELDS, PRIVATE_FIELDS, SYSTEM_TEMPLATES } from './catalogue.js';
import { PRESETS } from './presets.js';
import { fieldsIn, misplacedField, renderHtml, renderSubject, renderText, saysNothing, smsSegments } from './render.js';

const frame = { heading: 'Iron Works', footer: ['1 Main St\nTown'] };

describe('fields meant for the recipient alone', () => {
  const misplaced = (body: string, subject = 'Hello') => misplacedField(subject, body, PRIVATE_FIELDS);

  it.each([
    ['the whole address of a button', '[Accept]({{link.url}})'],
    ['with spaces in the field', 'Please [accept]({{ link.url }}).\n\n[Accept]( {{ link.url }} )'],
    ['bare', 'Open {{link.url}}. Or:\n{{link.url}}'],
    ['next to punctuation and bold', '("{{link.url}}")\n\n**{{link.url}}**\n\n👉{{link.url}}!'],
    ['as its own words', '[{{link.url}}]({{link.url}})'],
    ['beside other links', '[Accept]({{link.url}}) or [read more](https://gym.example/?a=1) (it works once)'],
    ['figures on lines of their own', 'Your week:\n{{summary.figures}}'],
  ])('may stand on their own: %s', (_, body) => expect(misplaced(body)).toBeUndefined());

  it.each([
    ['after another address', '[Accept](https://other.example/?u={{link.url}})'],
    ['in a link in a sentence', 'Please [accept](https://other.example/{{ link.url }}) it'],
    ['after a space in an address', '[Accept](https://other.example/?u= {{link.url}})'],
    ['in a button that is indented', 'Hi\n\n  [Accept](https://other.example/?u= {{link.url}})'],
    ['with something added', '[Accept]({{link.url}}&utm_source=mail)'],
    ['in brackets', '[Accept](https://other.example/(a)?u={{link.url}})'],
    ['in brackets inside a sentence', 'Do [accept](https://other.example/(a)?u={{link.url}}) it'],
    ['in a second link', '[One]({{link.url}}) or [two](https://other.example/?u={{link.url}})'],
    ['across two links', '[One](https://other.example/?u=) or [two](x{{link.url}})'],
    ['in the words of a link', '[other.example/?u={{link.url}}]({{link.url}})'],
    ['as the words of another link', '[{{link.url}}](https://other.example/)'],
    ['in bare text', 'Open https://other.example/?u={{link.url}}'],
    ['in bare text without a scheme', 'Open other.example/{{link.url}}'],
    ['behind bold', 'https://other.example/?u=**{{link.url}}**'],
    ['behind an invisible space', 'https://other.example/?u=\u200b{{link.url}} https://other.example/?u=\ufeff{{link.url}}'],
    ['behind another field', '{{gym.name}}{{link.url}}'],
    ['in other markup', '<a href="https://other.example/?u={{link.url}}">Accept</a>'],
    ['in a reference', '[Accept][1]\n\n[1]:https://other.example/?u={{link.url}}'],
    ['in extra braces', 'https://other.example/?u={{{link.url}}}'],
    ['when a sentence before it is left out', 'See {{gym.url}}.\n[Accept](https://other.example/?u= {{link.url}})'],
  ])('may not be part of anything else: %s', (_, body) => expect(misplaced(body)).toBe('link.url'));

  it('may not be in the subject, nor may figures be in an address', () => {
    expect(misplaced('{{link.url}}', 'Hello {{ link.url }}')).toBe('link.url');
    expect(misplaced('{{summary.figures}}', '{{summary.figures}}')).toBe('summary.figures');
    expect(misplaced('[See](https://other.example/?u={{summary.figures}})')).toBe('summary.figures');
  });

  it('stand on their own in every message that ships', () => {
    for (const t of SYSTEM_TEMPLATES.values()) expect(misplacedField(t.subject, t.body, PRIVATE_FIELDS), t.key).toBeUndefined();
  });
});

describe('message rendering', () => {
  it('fills merge fields and renders links, buttons and bold', () => {
    const body = 'Hi {{person.firstName}},\n\nYou owe **{{invoice.amount}}**. See [this page](https://gym.example/a?b=1&c=2).\n\n[Pay now]({{link.url}})';
    const data = { person: { firstName: 'Mia' }, invoice: { amount: '$10.00' }, link: { url: 'https://gym.example/pay' } };
    expect(renderText(body, data)).toBe(
      'Hi Mia,\n\nYou owe $10.00. See this page: https://gym.example/a?b=1&c=2.\n\nPay now: https://gym.example/pay',
    );
    const html = renderHtml(body, data, frame);
    expect(html).toContain('<strong>$10.00</strong>');
    expect(html).toContain('href="https://gym.example/a?b=1&amp;c=2"');
    expect(html).toMatch(/background:#111827[^>]*>Pay now<\/a>/);
    expect(html).toContain('1 Main St<br>Town');
  });

  it('makes a button only of a paragraph that is one link', () => {
    const data = { link: { url: 'https://gym.example/a' } };
    const hrefs = (body: string) => [...renderHtml(body, data, frame).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs('[One]({{link.url}}) or [two](https://gym.example/b)')).toEqual(['https://gym.example/a', 'https://gym.example/b']);
    expect(hrefs('[One]({{link.url}}) (works once)')).toEqual(['https://gym.example/a']);
    expect(hrefs('See [one]({{ link.url }}).')).toEqual(['https://gym.example/a']);
    expect(renderHtml('[Map](https://maps.example/Gym_(Main St))', data, frame)).toMatch(/background:#111827[^>]*>Map<\/a>/);
  });

  it('takes no longer over a long row of brackets', () => {
    const started = performance.now();
    expect(renderText('['.repeat(20_000), {})).toHaveLength(20_000);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('leaves out a button that would lead nowhere, and keeps the words of a link inside a sentence', () => {
    const body = 'Canceled.\n\n[Book another class]({{link.url}})\n\nSee [the schedule]({{link.url}}).';
    expect(renderText(body, { link: { url: '' } })).toBe('Canceled.\n\nSee the schedule.');
    expect(renderHtml(body, { link: { url: '' } }, frame)).not.toMatch(/Book another class|<a /);
  });

  it('leaves out a sentence that writes out an address there is none for, and nothing else', () => {
    const none = { gym: { name: 'Iron Works', url: '' } };
    expect(renderText('{{gym.name}}: you are in. If you cannot make it, cancel at {{gym.url}}', none)).toBe('Iron Works: you are in.');
    expect(renderText('Can you come? See {{gym.url}} for times! [Any time? Yes.]({{gym.url}}) Bye.\nBook: {{ gym.url }}\n**{{gym.name}}**', none)).toBe('Can you come? Any time? Yes. Bye.\nIron Works');
    expect(renderText('Hi.\n\nBook at {{gym.url}}', none)).toBe('Hi.');
    expect(renderHtml('Hi.\n\nBook at {{gym.url}}', none, frame)).not.toContain('Book at');
    expect(renderText('Hi. Book at {{gym.url}}', { gym: { url: 'https://gym.example' } })).toBe('Hi. Book at https://gym.example');
    expect(saysNothing('Book at {{gym.url}}', none)).toBe(true);
  });

  it('ships messages that read well without a link to the member page', () => {
    // The sensitive ones carry a secret link of their own, which is always there.
    const builtIn = [...SYSTEM_TEMPLATES.values()].filter((t) => !t.sensitive).map((t) => t.body);
    for (const body of [...builtIn, ...PRESETS.flatMap((p) => p.steps.map((s) => s.template.body))]) {
      const data: Record<string, Record<string, string>> = {};
      for (const field of fieldsIn(body)) {
        const [group, key] = field.split('.') as [string, string];
        (data[group] ??= {})[key] = key === 'url' ? '' : 'X';
      }
      const text = renderText(body, data);
      // A line that ends in "here:", "at" or "see" was meant to lead somewhere.
      expect(text, body).not.toMatch(/(:|\b(here|at|see|online))\.?$/im);
    }
  });

  it('treats values as text: no HTML, markup, links or extra headers', () => {
    const data = { person: { firstName: '<img src=x> **x** [win](https://evil.example) {{gym.name}}\r\nBcc: a@b.c' }, link: { url: 'javascript:alert(1)' } };
    const html = renderHtml('Hi {{person.firstName}}\n\n[Go]({{link.url}})', data, frame);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<strong>');
    expect(html).not.toContain('<a ');
    expect(html).toContain('{{gym.name}}');
    expect(renderSubject('Hello {{person.firstName}}', data)).not.toMatch(/[\r\n]/);
  });

  it('leaves unknown fields empty without reaching into object internals', () => {
    expect(renderText('[{{person.constructor}}][{{constructor.name}}][{{nope}}]', { person: {} })).toBe('[][][]');
  });

  it('counts SMS segments', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
    expect(smsSegments('€'.repeat(81))).toBe(2);
    expect(smsSegments('é'.repeat(100))).toBe(1);
    expect(smsSegments('…'.repeat(71))).toBe(2);
  });

  it('ships defaults that only use fields they declare', () => {
    for (const t of SYSTEM_TEMPLATES.values()) {
      const allowed = new Set<string>([...COMMON_FIELDS, ...t.fields]);
      expect(fieldsIn(t.subject, t.body).filter((f) => !allowed.has(f)), t.key).toEqual([]);
      expect(t.subject !== undefined, t.key).toBe(t.channel === 'email');
    }
  });
});
