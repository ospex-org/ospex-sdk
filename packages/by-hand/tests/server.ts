// A fake server on 127.0.0.1, on a port the OS chooses. It records every request it receives. Its port is the only
// one the network guard lets a test reach.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { allowedPorts } from './guard.js';

export interface Received {
  method: string;
  path: string;
  body: string;
}

/** An answer: a body to write as JSON; the bytes themselves, with any headers of their own; the start of a body whose end never comes; nothing at all, with the connection kept; a redirect; or a dropped connection. */
export type Reply =
  | { status: number; body: unknown }
  | { status: number; raw: string | Buffer; headers?: Record<string, string> }
  | { status: number; unended: string }
  | { silent: true }
  | { redirect: string }
  | { drop: true };

export class FakeServer {
  readonly received: Received[] = [];
  private server: Server | null = null;
  origin = '';

  constructor(private readonly handle: (r: Received) => Reply | Promise<Reply>) {}

  async start(): Promise<string> {
    const server = createServer((req, res) => void this.serve(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    allowedPorts.add(port);
    this.server = server;
    this.origin = `http://127.0.0.1:${port}`;
    return this.origin;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    allowedPorts.delete((server.address() as AddressInfo).port);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    this.server = null;
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const r: Received = { method: req.method ?? '', path: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') };
    this.received.push(r);
    const reply = await this.handle(r);
    if ('drop' in reply) {
      req.socket.destroy();
      return;
    }
    if ('redirect' in reply) {
      res.writeHead(302, { location: reply.redirect });
      res.end();
      return;
    }
    if ('silent' in reply) return;
    if ('unended' in reply) {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.write(reply.unended);
      return;
    }
    const text = 'raw' in reply ? reply.raw : JSON.stringify(reply.body, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    res.writeHead(reply.status, { 'content-type': 'application/json', ...('raw' in reply ? reply.headers : {}) });
    res.end(text);
  }
}
