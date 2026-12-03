import { ServerResponse } from 'http';

/**
 * Real-time updates via Server-Sent Events instead of a WebSocket
 * library like socket.io. SSE is a plain HTTP response the browser
 * keeps open (`new EventSource(...)` on the client) and needs no
 * extra dependency on either side — see the README section "How the
 * real-time part works" for the reasoning.
 */
export class SseHub {
  private clients = new Set<ServerResponse>();
  private heartbeat: ReturnType<typeof setInterval>;

  constructor() {
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (client.writableEnded || client.destroyed) {
          this.clients.delete(client);
          continue;
        }
        try {
          client.write(': ping\n\n');
        } catch {
          this.clients.delete(client);
        }
      }
    }, 25000);
    this.heartbeat.unref?.();
  }

  subscribe(res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
    res.on('error', () => this.clients.delete(res));
  }

  broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      if (client.writableEnded || client.destroyed) {
        this.clients.delete(client);
        continue;
      }
      try {
        client.write(payload);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
