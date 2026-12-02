// Shared steps for the command tests: a fresh example per test, the example's quote and bet, a book quote, and a
// bet whose record reads follow a script. Counts of signatures, posts and sends are read from what the fakes and the
// trace recorded, not from the tool's own words.

import { packNonce, type OspexOrder } from '@ospex/rules';
import type { Hex } from 'viem';
import { example, keystoresFlag, BETTOR_LABEL, GAME, MAKER, MAKER_LABEL, SET, START, type Example } from './example.js';
import { fakeOrderHash } from './fake-chain.js';
import { record, wireOrder, wireQuote } from './fake-courier.js';
import type { Reply } from './server.js';
import { command, type World } from './world.js';

/** Runs a test body with a fresh example, stopped after. */
export async function withExample(body: (e: Example) => Promise<void>): Promise<void> {
  const e = await example();
  try {
    await body(e);
  } finally {
    await e.stop();
  }
}

/** The example's quote: a bettor is offered the home team at +150, stake 0.03. */
export const quoteArgs = (e: Example, extra: readonly string[] = []): string[] => [
  'quote',
  MAKER_LABEL,
  '--game',
  '431',
  '--team',
  'home',
  '--price',
  '+150',
  '--stake',
  '0.03',
  ...keystoresFlag(e),
  ...extra,
];

/** The example's bet: the home team at +149, stake 0.01. */
export const betArgs = (e: Example, extra: readonly string[] = [], price = '+149', stake = '0.01'): string[] => [
  'bet',
  BETTOR_LABEL,
  '--game',
  '431',
  '--team',
  'home',
  '--price',
  price,
  '--stake',
  stake,
  ...keystoresFlag(e),
  ...extra,
];

/** The quote the example's quote command signs, at the example's head (time 1796180700, floor 0, version 0). */
export function exampleQuoteOrder(): OspexOrder {
  return {
    account: MAKER.address,
    gameId: GAME,
    scorer: SET.moneyline,
    lineTicks: 0,
    positionType: 1,
    oddsTick: 167,
    riskAmount: 30_000n,
    nonce: packNonce(0n, 0, 1_796_180_700n),
    expiry: START,
    minFill: 0n,
  };
}

/** The example quote's hash, by the tests' own copy of the order's typed data. */
export const exampleQuoteHash = (): Hex => fakeOrderHash(wireOrder(exampleQuoteOrder() as unknown as Record<string, unknown>));

export const BOOK_QUOTE = `0x${'51'.repeat(32)}` as Hex;

/** One maker quote on the side a home bet meets. */
export function bookQuote(e: Example, over: { oddsTick?: number; payable?: bigint; orderHash?: Hex } = {}): Hex {
  const orderHash = over.orderHash ?? BOOK_QUOTE;
  e.courier.quotes.B = [
    wireQuote({ orderHash, account: MAKER.address, positionType: 1, oddsTick: over.oddsTick ?? 167, remaining: 30_000n, payable: over.payable ?? 30_000n, recordNumber: 1 }),
  ];
  return orderHash;
}

/** A record step: its state and the record's other fields, or a whole reply. */
export type Step = ({ state: string } & Record<string, unknown>) | Reply;

const isReply = (s: Step): s is Reply => !('state' in s);

/**
 * Every bet POST answers 202 (queued, waiting its turn) and scripts that bet's record reads: `steps(n)` for the n-th
 * bet posted, from 0. The last step repeats. The posted hashes are returned, in order.
 */
export function scriptBets(e: Example, steps: (n: number) => Step[]): Hex[] {
  const hashes: Hex[] = [];
  e.courier.postOrder = (body, hash) => {
    const n = hashes.length;
    hashes.push(hash);
    e.courier.serveRecords(
      hash,
      steps(n).map((s) => {
        if (isReply(s)) return s;
        const { state, ...rest } = s;
        return { status: 200, body: record(hash, 'take', body.order, state, rest) };
      }),
    );
    return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
  };
  return hashes;
}

/** How many order signatures the run made. */
export const signatures = (w: World): number => w.trace.filter((t) => t === 'sign').length;

/** How many raw sends the fake node received. */
export const rawSends = (e: Example): number => e.chain.requests.filter((r) => r.method === 'eth_sendRawTransaction').length;

/** GETs of one record received by the fake courier. */
export const recordReads = (e: Example, hash: Hex): number =>
  e.courier.received.filter((r) => r.method === 'GET' && r.path.toLowerCase() === `/v1/orders/${hash.toLowerCase()}`).length;

/** Runs the command; its code. */
export const go = (w: World, argv: readonly string[]): Promise<number> => command(w, argv);

/** The posted bodies' orders, as wire fields. */
export const postedOrders = (e: Example): Array<Record<string, unknown>> => e.courier.orderPosts.map((p) => p.order);

export interface Hooks {
  onSleep?(w: World, ms: number): void;
  onTrace?(w: World, event: string): void;
}

/** Runs a command in a world whose hooks see the world itself. */
export async function runWith(e: Example, typed: Parameters<Example['world']>[0], argv: readonly string[], hooks: Hooks = {}, options: Parameters<Example['world']>[1] = {}) {
  const w: World = e.world(typed, {
    ...options,
    onSleep: (ms) => hooks.onSleep?.(w, ms),
    onTrace: (ev) => hooks.onTrace?.(w, ev),
  });
  const code = await go(w, argv);
  return { w, code, out: w.screen() };
}

/** The n-th bet's after-yes block (from 0): 98,321,590 at 1796180712, then 50 blocks and 88 seconds later each. */
export function afterYesBlock(n: number): { number: bigint; time: bigint } {
  return { number: 98_321_590n + 50n * BigInt(n), time: 1_796_180_712n + 88n * BigInt(n) };
}

/** Moves the head at each read after a yes, to that bet's after-yes block. */
export function movingHead(e: Example): (w: World, event: string) => void {
  let n = 0;
  return (_w, event) => {
    if (event !== 'read-after-yes') return;
    const b = afterYesBlock(n++);
    e.chain.head(b.number, b.time);
  };
}

/**
 * While the tool waits for a final block past a refused bet's end, makes one final, eight seconds past that end: the
 * fill proof can then complete. `filled` gives the refused bet's filled amount at that block.
 */
export function finalPastEnd(e: Example, filled: (hash: Hex) => bigint = () => 0n): (w: World) => void {
  return (w) => {
    const waits = w.screen().split('\n').filter((l) => l.startsWith('Waiting for a final block')).length;
    const proofs = w.screen().split('\n').filter((l) => l.startsWith('Final block')).length;
    const last = e.courier.orderPosts[e.courier.orderPosts.length - 1];
    if (waits <= proofs || last === undefined) return;
    const end = BigInt(last.order.expiry as string);
    if (e.chain.blocks.get(e.chain.finalized)!.timestamp >= end) return;
    const b = e.chain.final(e.chain.latest + 10n, end + 8n);
    const hash = e.courier.received.length > 0 ? lastPostedHash(e) : null;
    if (hash !== null) e.chain.filledRisk.set(hash.toLowerCase(), filled(hash));
    void b;
  };
}

/** The hash of the last order posted, as the fake courier computes it. */
export function lastPostedHash(e: Example): Hex | null {
  const last = e.courier.orderPosts[e.courier.orderPosts.length - 1];
  return last === undefined ? null : e.courier.hashOf(last.order);
}
