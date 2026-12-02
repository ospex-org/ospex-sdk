// The test network guard. Each test file imports it before any module of the tool, so it is in place before anything
// can connect. Only the loopback ports of the running test's fake servers may be reached. Any other connection is
// refused, and recorded so a test can assert that none was even attempted.

import net from 'node:net';

/** The loopback ports a test's fakes listen on: the only destinations allowed. */
export const allowedPorts = new Set<number>();

/** Every refused destination, as host:port. */
export const refused: string[] = [];

/** The platform's fetch, kept before anything can replace it. */
export const platformFetch: typeof fetch = globalThis.fetch.bind(globalThis);

const LOOPBACK = new Set(['127.0.0.1', '::ffff:127.0.0.1', undefined]);

function destination(args: unknown[]): { host: string | undefined; port: number | undefined; path: boolean } {
  const first = args[0];
  if (Array.isArray(first)) return destination(first);
  if (typeof first === 'object' && first !== null) {
    const o = first as Record<string, unknown>;
    return { host: typeof o.host === 'string' ? o.host : undefined, port: o.port === undefined ? undefined : Number(o.port), path: o.path !== undefined };
  }
  if (typeof first === 'string' && !/^[0-9]+$/.test(first)) return { host: undefined, port: undefined, path: true };
  return { host: typeof args[1] === 'string' ? args[1] : undefined, port: first === undefined ? undefined : Number(first), path: false };
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
  const d = destination(args);
  if (d.path || d.port === undefined || !allowedPorts.has(d.port) || !LOOPBACK.has(d.host)) {
    refused.push(`${d.host ?? '?'}:${d.port ?? '?'}`);
    throw new Error('the test network guard refused a connection');
  }
  return (connect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof connect;

/** A fetch that reaches only the given origins, refuses redirects, and records anything else it was asked for. */
export function guardedFetch(origins: readonly string[]): typeof fetch {
  const allowed = new Set(origins);
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!allowed.has(url.origin)) {
      refused.push(url.host);
      throw new TypeError('the test network guard refused a request');
    }
    if (init?.redirect !== 'error') {
      refused.push(`${url.host} (redirects not refused)`);
      throw new TypeError('the test network guard requires redirects to be refused');
    }
    return platformFetch(input, init);
  }) as typeof fetch;
}

// The global fetch is guarded too: nothing may reach past the fakes through it.
globalThis.fetch = guardedFetch([]);
