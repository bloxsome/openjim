import { randomUUID } from 'node:crypto';

/**
 * Message text: plain writing with merge fields and three bits of markup.
 *
 *   {{person.firstName}}   a merge field
 *   **bold**
 *   [Label](https://…)     a link; alone in a paragraph it becomes a button
 *
 * The markup is read from the template before any value is filled in, so a
 * value (someone's name, say) is only ever text: it cannot add a link, markup
 * or HTML to a message.
 */

export type MergeData = Record<string, Record<string, string | null | undefined> | undefined>;

const FIELD = /\{\{\s*([^{}]*?)\s*\}\}/g;
const INLINE = /(\*\*[^*\n]+\*\*|\[[^[\]\n]+\]\((?!\))[^()\s]*(?:\{\{[^{}]*\}\}[^()\s]*)?\))/g;
// Parentheses in the address come in pairs, so that a paragraph with two links, or with a remark in brackets after one, is not one link.
const LINK = /^\[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))+)\)$/;

/** Names of the merge fields a text uses. */
export function fieldsIn(...texts: Array<string | null | undefined>): string[] {
  const found = new Set<string>();
  for (const text of texts) for (const match of (text ?? '').matchAll(FIELD)) found.add(match[1]!);
  return [...found];
}

function fill(text: string, data: MergeData, map: (value: string) => string = (v) => v): string {
  return text.replace(FIELD, (_, name: string) => {
    const [group, key] = name.split('.', 2) as [string, string | undefined];
    const values = Object.hasOwn(data, group) ? data[group] : undefined;
    return map(key && values && Object.hasOwn(values, key) ? (values[key] ?? '') : '');
  });
}

export const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const isWebLink = (url: string) => /^https?:\/\//i.test(url);
/** Says nothing: only merge fields that are all empty (an invoice without tax has no line about tax), or a button that leads nowhere. */
const isEmpty = (paragraph: string, data: MergeData) => fill(LINK.exec(paragraph.trim())?.[2] ?? paragraph, data).trim() === '';
/** The paragraph without the sentences that write out an address there is none for: "Cancel at {{gym.url}}" would end in nothing. */
function withoutLostLinks(paragraph: string, data: MergeData): string {
  const leadsNowhere = (sentence: string) => fieldsIn(sentence).some((name) => name.endsWith('.url') && fill(`{{${name}}}`, data) === '');
  // Links with a label are put aside. Without an address, their words still say something.
  const links: string[] = [];
  const sentences = paragraph.replace(INLINE, (part) => `\0${links.push(part) - 1}\0`).split(/(?<=[.!?]\s+)|(?<=\n)/);
  const kept = sentences.filter((s) => !leadsNowhere(s));
  if (kept.length === sentences.length) return paragraph;
  return kept.join('').trimEnd().replace(/\0(\d+)\0/g, (_, i: string) => links[Number(i)]!);
}

const paragraphs = (body: string, data: MergeData) =>
  body
    .replaceAll('\r\n', '\n')
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => withoutLostLinks(paragraph, data))
    .filter((paragraph) => !isEmpty(paragraph, data));

/** Whether nothing is left of a message for lack of what it was about. */
export const saysNothing = (body: string, data: MergeData): boolean => paragraphs(body, data).length === 0;

/** One line, whatever the template or its values contain. */
export const renderSubject = (subject: string, data: MergeData): string => fill(subject, data).replace(/\s+/g, ' ').trim().slice(0, 250);

export function renderText(body: string, data: MergeData): string {
  return paragraphs(body, data)
    .map((paragraph) =>
      paragraph
        .split(INLINE)
        .map((part) => {
          const link = LINK.exec(part);
          if (link) {
            const label = fill(link[1]!, data);
            const url = fill(link[2]!, data).trim();
            return label === url || !url ? label : `${label}: ${url}`;
          }
          return fill(part.startsWith('**') && part.endsWith('**') && part.length > 4 ? part.slice(2, -2) : part, data);
        })
        .join(''),
    )
    .join('\n\n');
}

const BUTTON = 'display:inline-block;padding:12px 20px;background:#111827;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:600';

function renderParagraph(paragraph: string, data: MergeData): string {
  const alone = LINK.exec(paragraph.trim());
  const html = (text: string) => escapeHtml(fill(text, data));
  const anchor = (label: string, target: string, style: string) => {
    const url = fill(target, data).trim();
    return isWebLink(url) ? `<a href="${escapeHtml(url)}" style="${style}">${html(label)}</a>` : html(label);
  };
  if (alone) return `<p style="margin:24px 0">${anchor(alone[1]!, alone[2]!, BUTTON)}</p>`;
  const inner = paragraph
    .split(INLINE)
    .map((part) => {
      const link = LINK.exec(part);
      if (link) return anchor(link[1]!, link[2]!, 'color:#1d4ed8');
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return `<strong>${html(part.slice(2, -2))}</strong>`;
      return html(part);
    })
    .join('')
    .replaceAll('\n', '<br>');
  return `<p style="margin:0 0 16px">${inner}</p>`;
}

export interface EmailFrame {
  heading: string;
  /** Plain lines under the message: who sent it and why. */
  footer: string[];
  unsubscribeUrl?: string;
}

export function renderHtml(body: string, data: MergeData, frame: EmailFrame): string {
  const footer = frame.footer.filter(Boolean).map((line) => escapeHtml(line).replaceAll('\n', '<br>'));
  if (frame.unsubscribeUrl) footer.push(`<a href="${escapeHtml(frame.unsubscribeUrl)}" style="color:#6b7280">Unsubscribe</a>`);
  return [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>',
    '<body style="margin:0;padding:24px;background:#f3f4f6;font:16px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">',
    `<p style="margin:0 0 24px;font-weight:700">${escapeHtml(frame.heading)}</p>`,
    ...paragraphs(body, data).map((p) => renderParagraph(p, data)),
    '</div>',
    `<div style="max-width:560px;margin:16px auto 0;font-size:13px;color:#6b7280">${footer.join('<br>')}</div>`,
    '</body></html>',
  ].join('\n');
}

/**
 * The first of these fields that the text puts anywhere but on its own: in the subject, inside a longer address, or as the words of
 * a link to somewhere else. Judged by what comes out, so that it holds for every way to write a link, also one a mail app makes of
 * bare text.
 */
export function misplacedField(subject: string | null | undefined, body: string, fields: readonly string[]): string | undefined {
  const used = fieldsIn(subject, body);
  return fields.find((field) => {
    if (!used.includes(field)) return false;
    if (fieldsIn(subject).includes(field)) return true;
    const mark = `https://${randomUUID()}.invalid/`;
    // Without a link to the member page, sentences are left out and others move together.
    return ['X', ''].some((gymUrl) => {
      const data: MergeData = Object.create(null);
      const set = (name: string, value: string) => {
        const [group, key = ''] = name.split('.', 2) as [string, string | undefined];
        (data[group] ??= Object.create(null) as Record<string, string>)[key] = value;
      };
      for (const name of used) set(name, 'X');
      set('gym.url', gymUrl);
      set(field, mark);
      const links = [...renderHtml(body, data, { heading: '', footer: [] }).matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)];
      if (links.some(([link, href]) => link.includes(mark) && href !== mark)) return true;
      // Without a letter or digit next to it, there is no other address it could be part of. Only plain spaces count:
      // an invisible one would not end an address.
      const words = renderText(body, data).split(/[ \t\r\n]+/);
      return words.some((word) => word.includes(mark) && /[\p{L}\p{N}]/u.test(word.replace(mark, '')));
    });
  });
}

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
const GSM_EXTENDED = new Set('^{}\\[~]|€\f');

/** How many texts a carrier will bill for. One character outside the basic set more than halves the room. */
export function smsSegments(body: string): number {
  let units = 0;
  let gsm = true;
  for (const ch of body) {
    if (GSM_BASIC.has(ch)) units += 1;
    else if (GSM_EXTENDED.has(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return units <= 160 ? 1 : Math.ceil(units / 153);
  return body.length <= 70 ? 1 : Math.ceil(body.length / 67);
}
