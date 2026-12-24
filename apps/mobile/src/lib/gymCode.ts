/**
 * Accepts a bare gym code ("iron-temple") or a pasted join link
 * ("https://gym.example/join/iron-temple?x=1") and returns the code.
 */
export function gymCodeFrom(input: string): string {
  const text = input.trim();
  if (!/[/:?#]/.test(text)) return text.toLowerCase();
  const path = text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
  const parts = path.split('/').filter(Boolean);
  const after = parts.findIndex((p) => p.toLowerCase() === 'join' || p.toLowerCase() === 'orgs');
  // ".../join/<code>" and ".../<code>/join" are both understood; otherwise the last part of the path is the code.
  const last = parts[parts.length - 1]?.toLowerCase() === 'join' ? parts[parts.length - 2] : parts[parts.length - 1];
  const code = after >= 0 && parts[after + 1] ? parts[after + 1] : last;
  let decoded = code ?? '';
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep the raw text; the lookup will simply not find it.
  }
  return decoded.toLowerCase();
}
