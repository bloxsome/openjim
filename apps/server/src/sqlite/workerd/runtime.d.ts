/** What the test runner uses of Cloudflare's runtime. */
declare module 'cloudflare:workers' {
  export class DurableObject {
    protected ctx: { storage: import('../durable.js').DurableStorage };
  }
}
declare module 'cloudflare:node' {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}
declare module 'the-test-file';
declare module '*.sql' {
  const text: string;
  export default text;
}
interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}
