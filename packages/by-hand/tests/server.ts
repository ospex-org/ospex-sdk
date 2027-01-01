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

/** An answer: a body to write as JSON; the bytes themselves, with any headers of their own; the start of a body whose end never comes, with any headers of its own; a piece of a body that comes again and again, with no end; nothing at all, with the connection kept; a redirect; or a dropped connection. */
export type Reply =
  | { status: number; body: unknown }
  | { status: number; raw: string | Buffer; headers?: Record<string, string> }
  | { status: number; unended: string; headers?: Record<string, string> }
  | { status: number; paced: string }
  | { silent: true }
  | { redirect: string }
  | { drop: true };

/** The start of a node's answer, for a body whose end never comes. */
export const UNENDED_RPC = '{"jsonrpc":';

/** What a node can leave a request in, and how many answers have their headers in by then. */
export const UNFINISHED: ReadonlyArray<{ name: string; reply: Reply; headers: number }> = [
  { name: 'no headers come', reply: { silent: true }, headers: 0 },
  { name: 'a body stands still', reply: { status: 200, unended: UNENDED_RPC }, headers: 1 },
  { name: 'a body comes a little at a time', reply: { status: 200, paced: ' ' }, headers: 1 },
];

/** How often the next piece of a paced body comes. */
const PACE_MS = 10;

export class FakeServer {
  readonly received: Received[] = [];
  /** How many pieces of paced bodies were sent. */
  pieces = 0;
  /** How many answers lost their connection before they were whole. */
  cutOff = 0;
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
    res.once('close', () => {
      if (!res.writableFinished) this.cutOff += 1;
    });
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
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.write(reply.unended);
      return;
    }
    if ('paced' in reply) {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      const every = setInterval(() => {
        this.pieces += 1;
        res.write(reply.paced);
      }, PACE_MS);
      res.once('close', () => clearInterval(every));
      return;
    }
    const text = 'raw' in reply ? reply.raw : JSON.stringify(reply.body, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    res.writeHead(reply.status, { 'content-type': 'application/json', ...('raw' in reply ? reply.headers : {}) });
    res.end(text);
  }
}
