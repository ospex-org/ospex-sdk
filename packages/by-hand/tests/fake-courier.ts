// A fake courier: its status, its book, its order records and its stops, in the courier's own wire shapes (its
// status route, its book read and its order record, as its API reference describes them). It records every request.

import { getAddress, type Address, type Hex } from 'viem';
import { fakeOrderHash, SET } from './fake-chain.js';
import { FakeServer, type Received, type Reply } from './server.js';

export interface WireQuote {
  orderHash: Hex;
  account: Address;
  positionType: 0 | 1;
  oddsTick: number;
  remaining: string;
  payable: string;
  recordNumber: number;
}

export interface BlockNamed {
  number: string;
  hash: Hex;
  time: string;
}

/** The status's set, as the courier serves it: chainId and entryId as decimal strings, coinDecimals a number. */
export function statusSet(): Record<string, unknown> {
  return {
    chainId: '137',
    signpost: SET.signpost,
    entryId: '2',
    commit: '0x37585ae3dbb57ffa214c826fc99fa6bcb423257d',
    core: SET.core,
    markets: SET.markets,
    positions: SET.positions,
    matching: SET.matching,
    moneyline: SET.moneyline,
    spread: SET.spread,
    total: SET.total,
    relay: SET.relay,
    coin: SET.coin,
    coinDecimals: 6,
    games: SET.games,
    timelock: SET.timelock,
    readAt: { number: '98321000', hash: `0x${'ab'.repeat(32)}` },
  };
}

/** A quote of the book, as the courier lists it. */
export function wireQuote(q: { orderHash: Hex; account: Address; positionType: 0 | 1; oddsTick: number; remaining: bigint; payable: bigint; recordNumber: number }): WireQuote & Record<string, unknown> {
  const hundredths = Math.floor((q.oddsTick * 100) / (q.oddsTick - 100));
  return {
    orderHash: q.orderHash,
    account: getAddress(q.account),
    positionType: q.positionType,
    oddsTick: q.oddsTick,
    perLot: { bettor: q.oddsTick - 100, maker: 100 },
    bettorPrice: `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`,
    remaining: q.remaining.toString(),
    payable: q.payable.toString(),
    minFill: '0',
    expiry: '1796184000',
    recordNumber: q.recordNumber,
  };
}

/** The order's ten fields, as a record serves them. */
export function wireOrder(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = typeof v === 'bigint' ? v.toString() : v;
  return out;
}

/** A bet's or a quote's record. */
export function record(hash: Hex, role: 'rest' | 'take', order: Record<string, unknown>, state: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = { orderHash: hash, role, state, order: wireOrder(order), ended: null };
  if (role === 'take') base.cross = null;
  return { ...base, ...extra };
}

export class FakeCourier {
  status: () => Reply = () => ({ status: 200, body: { run: null, set: statusSet() } });
  /** The book, by side: the quotes listed, in the courier's order. */
  quotes: Record<'A' | 'B', Array<ReturnType<typeof wireQuote>>> = { A: [], B: [] };
  bookBlock: BlockNamed = { number: '98321581', hash: `0x${'cd'.repeat(32)}`, time: '1796180705' };
  pageSize = 50;
  /** The book's answer; by default, from `quotes`, in pages. */
  book: (q: URLSearchParams) => Reply = (q) => this.defaultBook(q);
  /** The records served by GET, by hash: each read takes the next; the last repeats. */
  readonly records = new Map<string, Reply[]>();
  /** The answer to a POST of an order; by default, a record made from the body. */
  postOrder: (body: { role: string; order: Record<string, unknown>; signature: Hex }, hash: Hex) => Reply = (b, hash) =>
    b.role === 'rest' ? { status: 201, body: record(hash, 'rest', b.order, 'resting') } : { status: 202, body: record(hash, 'take', b.order, 'queued', { turn: 'waiting' }) };
  /** The answer to a POST of a stop. */
  postStop: (body: { account: Address; orderHashes: Hex[]; signature: Hex }) => Reply = (b) => ({
    status: 200,
    body: { account: b.account, results: b.orderHashes.map((h) => ({ orderHash: h, status: 'stopped' })) },
  });
  /** The hash of a posted order, as the courier computes it: by default the fake contract's. */
  hashOf: (order: Record<string, unknown>) => Hex = fakeOrderHash;

  readonly server = new FakeServer((r) => this.serve(r));

  get received(): Received[] {
    return this.server.received;
  }
  /** The order POSTs received. */
  get orderPosts(): Array<{ role: string; order: Record<string, unknown>; signature: Hex }> {
    return this.received.filter((r) => r.method === 'POST' && r.path === '/v1/orders').map((r) => JSON.parse(r.body) as { role: string; order: Record<string, unknown>; signature: Hex });
  }
  get stopPosts(): Array<{ account: Address; orderHashes: Hex[]; signature: Hex }> {
    return this.received.filter((r) => r.method === 'POST' && r.path === '/v1/stops').map((r) => JSON.parse(r.body) as { account: Address; orderHashes: Hex[]; signature: Hex });
  }

  /** Scripts the GETs of one record. */
  serveRecords(hash: Hex, replies: Reply[]): void {
    this.records.set(hash.toLowerCase(), [...replies]);
  }

  private defaultBook(q: URLSearchParams): Reply {
    const side = q.get('side') === 'A' ? 'A' : 'B';
    const after = q.get('after');
    const all = this.quotes[side];
    let start = 0;
    if (after !== null) {
      const [tick, rec] = after.split(':').map(Number);
      start = all.findIndex((x) => x.oddsTick === tick && x.recordNumber === rec) + 1;
    }
    const page = all.slice(start, start + this.pageSize);
    const last = page[page.length - 1];
    const more = start + this.pageSize < all.length;
    return {
      status: 200,
      body: {
        gameId: q.get('gameId'),
        market: { scorer: q.get('scorer'), lineTicks: 0, marketKey: `0x${'ee'.repeat(32)}` },
        block: this.bookBlock,
        final: this.bookBlock,
        sides: {
          [side]: {
            side,
            quotes: page,
            scanned: page.length,
            marked: 0,
            live: page.length,
            endedOnChain: 0,
            markedCancelled: 0,
            markedFilled: 0,
            endedBy: more ? null : 'book',
            next: more && last !== undefined ? { oddsTick: last.oddsTick, recordNumber: last.recordNumber } : null,
            limit: this.pageSize,
          },
        },
        accounts: {},
        bound: 200,
      },
    };
  }

  private serve(r: Received): Reply {
    const url = new URL(r.path, 'http://127.0.0.1');
    if (r.method === 'GET' && url.pathname === '/v1/status') return this.status();
    if (r.method === 'GET' && url.pathname === '/v1/book') return this.book(url.searchParams);
    if (r.method === 'GET' && url.pathname.startsWith('/v1/orders/')) {
      const hash = url.pathname.slice('/v1/orders/'.length).toLowerCase();
      const script = this.records.get(hash);
      if (script === undefined || script.length === 0) return { status: 404, body: { error: 'The courier holds no order of this hash.', code: 'UNKNOWN_ORDER' } };
      return script.length > 1 ? (script.shift() as Reply) : (script[0] as Reply);
    }
    if (r.method === 'POST' && url.pathname === '/v1/orders') {
      const body = JSON.parse(r.body) as { role: string; order: Record<string, unknown>; signature: Hex };
      return this.postOrder(body, this.hashOf(body.order));
    }
    if (r.method === 'POST' && url.pathname === '/v1/stops') return this.postStop(JSON.parse(r.body) as { account: Address; orderHashes: Hex[]; signature: Hex });
    return { status: 404, body: { error: 'No such route.', code: 'NOT_FOUND' } };
  }
}
