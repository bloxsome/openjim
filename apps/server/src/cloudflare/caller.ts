/** The request with the address of who sent it, as Cloudflare saw it. Callers can send this header too, so whatever it says is replaced. */
export function fromCaller(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? '127.0.0.1');
  return new Request(request, { headers });
}
