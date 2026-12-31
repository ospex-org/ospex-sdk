import assert from 'node:assert/strict';
import type { Reply } from './server.js';

/** The tests' own copy of the bound of bytes. */
export const MOST_BYTES = 1_048_576;

/** The tests' own copy of the words of a refusal. */
export const refusedLine = (route: string, over: string): string =>
  `The courier's answer to ${route} was refused: it holds ${over}. Nothing of it was used, and this command signs nothing more.`;
export const OVER_BYTES = 'more than 1,048,576 bytes';

export const BOOK = 'GET /v1/book';
export const ORDERS = 'POST /v1/orders';

/** A body as JSON with spaces after it, up to this many bytes: the same value to whatever parses it, at any size. */
export function padded(body: unknown, size: number): string {
  const text = JSON.stringify(body);
  return text + ' '.repeat(size - Buffer.byteLength(text));
}

/** An honest answer that spaces take one byte over the bound. */
export function tooLong(reply: Reply): Reply {
  assert.ok('body' in reply);
  return { status: reply.status, raw: padded(reply.body, MOST_BYTES + 1) };
}
