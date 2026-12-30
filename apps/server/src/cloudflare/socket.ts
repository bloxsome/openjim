import { CloudflareSocket as Socket } from 'pg-cloudflare';

/**
 * pg's socket on Cloudflare. The original waits for more to read when it is
 * closed, and reports that as an error: every connection that is no longer
 * needed would be logged as a lost one.
 */
export class CloudflareSocket extends Socket {
  private ended = false;

  override end(...args: Parameters<Socket['end']>): this {
    this.ended = true;
    return super.end(...args);
  }

  override emit(event: string, ...args: unknown[]): boolean {
    // Whoever closes a connection waits to hear that it is closed, however that came about.
    return this.ended && event === 'error' ? super.emit('close') : super.emit(event, ...args);
  }
}
