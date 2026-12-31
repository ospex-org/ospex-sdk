// The courier's four routes. Redirects are refused, each request has a timeout, and the courier's address is never
// printed. A GET is tried at most twice; a POST is made once (a bet's one identical repeat is bet.ts's to make).
// Every answer is parsed with zod against the courier's actual wire shape, and then checked for identity.

import { getAddress, isAddress, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { asRecord } from './chain.js';
import { checkInterrupt, Interrupted, type Context } from './context.js';
import { commas } from './render.js';
import { KNOWN_CODES, OVER, X11, X6 } from './words.js';

/** The most bytes taken in of one answer, counted as they arrive from `fetch`, which has unpacked them by then. */
const ANSWER_BYTES = 1_048_576;
/** The most quotes on one side of a page of the book: what is asked for, and what is taken. */
const PAGE_QUOTES = 50;
const OVER_BYTES = OVER.bytes(commas(ANSWER_BYTES));

/** The courier gave no usable answer to a GET after two requests: X3b. */
export class CourierSilent {
  constructor(readonly route: string) {}
}

/** The courier's answer is not one this tool can read: X6; or, with `over`, it was refused for what it holds: X11. */
export class CourierUnreadable {
  constructor(
    readonly route: string,
    readonly over: string | null = null,
  ) {}

  /** The line that says it. */
  get line(): string {
    return this.over === null ? X6(this.route) : X11(this.route, this.over);
  }
}

export const ROUTES = {
  status: 'GET /v1/status',
  book: 'GET /v1/book',
  record: 'GET /v1/orders/{hash}',
  post: 'POST /v1/orders',
  stop: 'POST /v1/stops',
} as const;

// ── Shapes ──────────────────────────────────────────────────────────────

const HASH = /^0x[0-9a-fA-F]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;

const Hash = z.string().regex(HASH);
const Decimal = z.string().regex(DECIMAL);
const AddressText = z.string().refine((s) => isAddress(s, { strict: false }));

const StatusSet = z.object({
  chainId: Decimal,
  signpost: AddressText,
  entryId: Decimal,
  core: AddressText,
  markets: AddressText,
  positions: AddressText,
  matching: AddressText,
  moneyline: AddressText,
  spread: AddressText,
  total: AddressText,
  relay: AddressText,
  coin: AddressText,
  coinDecimals: z.number().int().nonnegative(),
  games: AddressText,
  timelock: AddressText,
});
const Status = z.object({ set: StatusSet });
export type CourierSet = z.infer<typeof StatusSet>;

const BlockNamed = z.object({ number: Decimal, hash: Hash, time: Decimal });

const Quote = z.object({
  orderHash: Hash,
  account: AddressText,
  positionType: z.union([z.literal(0), z.literal(1)]),
  oddsTick: z.number().int().min(101).max(10_100),
  remaining: Decimal,
  payable: Decimal,
  recordNumber: z.number().int().nonnegative(),
});
const Cursor = z.object({ oddsTick: z.number().int().nonnegative(), recordNumber: z.number().int().nonnegative() });
const SidePage = z.object({ quotes: z.array(Quote), next: Cursor.nullable() });
const Book = z.object({
  gameId: Decimal,
  market: z.object({ scorer: AddressText, lineTicks: z.number().int() }),
  block: BlockNamed,
  sides: z.object({ A: SidePage.optional(), B: SidePage.optional() }),
});

export interface BookQuote {
  orderHash: Hex;
  account: Address;
  positionType: 0 | 1;
  oddsTick: number;
  remaining: bigint;
  payable: bigint;
  recordNumber: number;
}

export interface BookPage {
  block: bigint;
  /** The same block with its hash and its time, as the courier names it. */
  readAt: { number: string; hash: string; time: string };
  quotes: BookQuote[];
  next: { oddsTick: number; recordNumber: number } | null;
}

const Verdict = z.object({ code: z.string(), error: z.string().optional() }).passthrough();
/**
 * The Cross's other keys, as the courier's API reference lists them: present or absent, they are not read. A key in
 * neither list is an unknown structured field (X6), so a renamed `txHash` or `answer` is never read as their absence.
 */
const CROSS_OTHER_KEYS = [
  'block', 'takerRisk', 'unfilled', 'pulls', 'paysBack', 'paysBackRefused', 'gas', 'nonce', 'fees', 'cost', 'receipt', 'final',
  'betFilled', 'evidence', 'values', 'expiry', 'pinnedOn', 'affected', 'replacedBy', 'replacedByOurs', 'recordedPulls',
  'recordedPaysBack', 'recordedPaysBackRefused', 'reconciled', 'intentAt', 'signedAt', 'gateAt', 'answeredAt',
  'receiptSeenAt', 'outcomeAt', 'legs',
] as const;
const Cross = z
  .object({
    state: z.string(),
    handOffs: z.number().int().nonnegative(),
    reason: z.string().optional(),
    txHash: Hash.optional(),
    message: z.string().optional(),
    answer: z.unknown().optional(),
    ...Object.fromEntries(CROSS_OTHER_KEYS.map((k) => [k, z.unknown().optional()])),
  })
  .strict();
/** The record's other keys, as the courier's API reference lists them: not read. A key in neither list is X6. */
const RECORD_OTHER_KEYS = ['recordNumber', 'receivedAt', 'receivedBlock', 'chainTime', 'signature', 'marketKey', 'endedAt', 'endedBlock'] as const;
const RecordShape = z
  .object({
    orderHash: Hash,
    role: z.enum(['rest', 'take']),
    state: z.string(),
    order: z.unknown().refine((o) => o !== undefined),
    ended: z.string().nullable(),
    turn: z.enum(['waiting', 'checking', 'sending']).optional(),
    verdict: Verdict.optional(),
    cross: Cross.nullable().optional(),
    message: z.string().optional(),
    ...Object.fromEntries(RECORD_OTHER_KEYS.map((k) => [k, z.unknown().optional()])),
  })
  .strict();

export const BET_STATES = [
  'queued',
  'refused',
  'lapsed',
  'stopped',
  'unknown',
  'sent',
  'pending',
  'confirmed',
  'reverted',
  'expired unmined',
  'replaced',
  'not sent',
] as const;
export const QUOTE_STATES = ['resting', 'stopped', 'expired', 'filled', 'cancelled'] as const;
const ENDS = ['stopped', 'expired', 'filled', 'cancelled'] as const;
const CROSS_STATES = ['queued', 'unknown', 'sent', 'pending', 'confirmed', 'reverted', 'expired unmined', 'replaced', 'not sent'] as const;

export interface OrderRecord {
  orderHash: Hex;
  role: 'rest' | 'take';
  state: string;
  /** The ten fields as the record serves them, read later against the order's own. */
  order: unknown;
  ended: string | null;
  turn: 'waiting' | 'checking' | 'sending' | undefined;
  verdictCode: string | undefined;
  cross:
    | {
        state: string;
        handOffs: number;
        reason: string | undefined;
        txHash: Hex | undefined;
        answered: boolean;
      }
    | null
    | undefined;
  /** Whether the record carried prose this tool does not display. */
  prose: boolean;
}

/** Reads a record: its shape, its states from their fixed lists, and its codes from the known list. Null if unreadable. */
export function readRecord(raw: unknown): OrderRecord | null {
  const parsed = RecordShape.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  if (r.role === 'rest') {
    if (!(QUOTE_STATES as readonly string[]).includes(r.state)) return null;
    if (r.turn !== undefined || r.verdict !== undefined || r.cross !== undefined) return null;
  } else {
    if (!(BET_STATES as readonly string[]).includes(r.state)) return null;
    // A bet's record always holds its Cross, or null where none is ready.
    if (r.cross === undefined) return null;
    if ((r.state === 'queued') !== (r.turn !== undefined)) return null;
    if (r.verdict !== undefined && !KNOWN_CODES.has(r.verdict.code)) return null;
    // A refusal and a lapse carry the verdict that decided them.
    if ((r.state === 'refused' || r.state === 'lapsed') && r.verdict === undefined) return null;
    if (r.cross !== null && !(CROSS_STATES as readonly string[]).includes(r.cross.state)) return null;
  }
  if (r.ended !== null && !(ENDS as readonly string[]).includes(r.ended)) return null;
  const prose = r.message !== undefined || r.verdict?.error !== undefined || (r.cross !== null && r.cross !== undefined && r.cross.message !== undefined);
  return {
    orderHash: r.orderHash.toLowerCase() as Hex,
    role: r.role,
    state: r.state,
    order: r.order,
    ended: r.ended,
    turn: r.turn,
    verdictCode: r.verdict?.code,
    cross:
      r.cross === undefined || r.cross === null
        ? r.cross
        : {
            state: r.cross.state,
            handOffs: r.cross.handOffs,
            reason: r.cross.reason,
            txHash: r.cross.txHash === undefined ? undefined : (r.cross.txHash.toLowerCase() as Hex),
            answered: r.cross.answer !== undefined,
          },
    prose,
  };
}

const Refusal = z.object({ code: z.string(), error: z.string().optional() }).passthrough();

const StopResult = z
  .object({
    orderHash: Hash,
    status: z.enum(['stopped', 'already stopped', 'stopped ahead', 'refused']),
    code: z.string().optional(),
    error: z.string().optional(),
    handOff: z.object({}).passthrough().optional(),
  })
  // Exactly the courier's result keys: a renamed handOff is never read as no hand-off.
  .strict();
const StopAnswer = z.object({ account: AddressText, results: z.array(StopResult) });

// ── Requests ────────────────────────────────────────────────────────────

/** An answer over a bound, refused whole: what it holds, as X11 says it. */
type Over = { kind: 'over'; over: string };
type Exchange = { kind: 'answer'; status: number; body: unknown; json: boolean } | { kind: 'none' } | Over;

/** A body's text, or null once it passes ANSWER_BYTES: the rest is not taken, and what was taken is dropped. Throws once `ends` is aborted, also while the body stands still. */
async function boundedText(body: ReadableStream<Uint8Array> | null, ends: AbortSignal): Promise<string | null> {
  if (body === null) return '';
  const held = new Uint8Array(ANSWER_BYTES);
  let size = 0;
  const reader = body.getReader();
  const letGo = (): void => void reader.cancel().catch(() => undefined);
  ends.addEventListener('abort', letGo, { once: true });
  for (;;) {
    const { done, value } = await reader.read();
    ends.throwIfAborted();
    if (done) return new TextDecoder().decode(held.subarray(0, size));
    if (size + value.byteLength > ANSWER_BYTES) {
      letGo();
      return null;
    }
    held.set(value, size);
    size += value.byteLength;
  }
}

/** Whether a part of a parsed answer has under this name a list of more than `most` entries: asked before zod walks it. */
function longer(part: unknown, name: string, most: number): boolean {
  const list = asRecord(part)?.[name];
  return Array.isArray(list) && list.length > most;
}

export class Courier {
  constructor(
    private readonly ctx: Context,
    private readonly base: string,
  ) {}

  /** One physical request, which its time-out and Ctrl+C can end up to the last byte of its answer. */
  private async once(method: 'GET' | 'POST', path: string, body?: string): Promise<Exchange> {
    checkInterrupt(this.ctx);
    const ends = new AbortController();
    const end = (): void => ends.abort();
    const timer = setTimeout(end, this.ctx.timeoutMs);
    this.ctx.signal.addEventListener('abort', end, { once: true });
    try {
      const res = await this.ctx.fetch(`${this.base}${path}`, {
        method,
        redirect: 'error',
        signal: ends.signal,
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body }),
      });
      const text = await boundedText(res.body, ends.signal);
      if (text === null) return { kind: 'over', over: OVER_BYTES };
      try {
        return { kind: 'answer', status: res.status, body: JSON.parse(text) as unknown, json: true };
      } catch {
        return { kind: 'answer', status: res.status, body: null, json: false };
      }
    } catch {
      // The error names the courier's address: dropped here, whole.
      if (this.ctx.signal.aborted) throw new Interrupted();
      return { kind: 'none' };
    } finally {
      clearTimeout(timer);
      this.ctx.signal.removeEventListener('abort', end);
    }
  }

  /** A GET: at most two requests. A failed request is no answer, or a 5xx; an answer over the bound of bytes, whatever its status, is refused at once. */
  private async get(route: string, path: string, accept: (status: number) => boolean): Promise<{ status: number; body: unknown }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ex = await this.once('GET', path);
      if (ex.kind === 'over') throw new CourierUnreadable(route, ex.over);
      if (ex.kind === 'none' || ex.status >= 500) continue;
      if (!ex.json || !accept(ex.status)) throw new CourierUnreadable(route);
      return { status: ex.status, body: ex.body };
    }
    throw new CourierSilent(route);
  }

  async status(): Promise<CourierSet> {
    const { body } = await this.get(ROUTES.status, '/v1/status', (s) => s === 200);
    const parsed = Status.safeParse(body);
    if (!parsed.success) throw new CourierUnreadable(ROUTES.status);
    return parsed.data.set;
  }

  /** One page of one side of one market at one line. The answer must be for that game, market, line and side. */
  async bookPage(gameId: bigint, scorer: Address, lineTicks: number, side: 'A' | 'B', after: { oddsTick: number; recordNumber: number } | null): Promise<BookPage> {
    const query = `gameId=${gameId}&scorer=${scorer}&lineTicks=${lineTicks}&side=${side}${after === null ? '' : `&after=${after.oddsTick}:${after.recordNumber}`}&limit=${PAGE_QUOTES}`;
    const { body } = await this.get(ROUTES.book, `/v1/book?${query}`, (s) => s === 200);
    if (Object.values(asRecord(asRecord(body)?.['sides']) ?? {}).some((page) => longer(page, 'quotes', PAGE_QUOTES))) throw new CourierUnreadable(ROUTES.book, OVER.quotes(PAGE_QUOTES));
    const parsed = Book.safeParse(body);
    if (!parsed.success) throw new CourierUnreadable(ROUTES.book);
    const b = parsed.data;
    const page = b.sides[side];
    if (page === undefined || BigInt(b.gameId) !== gameId || getAddress(b.market.scorer) !== getAddress(scorer) || b.market.lineTicks !== lineTicks) {
      throw new CourierUnreadable(ROUTES.book);
    }
    const position = side === 'A' ? 0 : 1;
    if (page.quotes.some((q) => q.positionType !== position)) throw new CourierUnreadable(ROUTES.book);
    return {
      block: BigInt(b.block.number),
      readAt: { ...b.block, hash: b.block.hash.toLowerCase() },
      quotes: page.quotes.map((q) => ({
        orderHash: q.orderHash.toLowerCase() as Hex,
        account: getAddress(q.account),
        positionType: q.positionType,
        oddsTick: q.oddsTick,
        remaining: BigInt(q.remaining),
        payable: BigInt(q.payable),
        recordNumber: q.recordNumber,
      })),
      next: page.next,
    };
  }

  /**
   * One side of one market at one line, at most four pages of fifty, in the courier's order (lowest tick, then record number),
   * each hash kept once. With `stopAbove`, reading stops once a listed tick is above it; with `until`, once that hash
   * is listed.
   */
  async readSide(gameId: bigint, scorer: Address, lineTicks: number, side: 'A' | 'B', stop: { stopAbove?: number; until?: Hex }): Promise<{ pages: BookPage[]; quotes: BookQuote[] }> {
    const pages: BookPage[] = [];
    const quotes: BookQuote[] = [];
    const seen = new Set<string>();
    let after: { oddsTick: number; recordNumber: number } | null = null;
    for (let i = 0; i < 4; i++) {
      const page = await this.bookPage(gameId, scorer, lineTicks, side, after);
      pages.push(page);
      let done = false;
      for (const q of page.quotes) {
        if (seen.has(q.orderHash)) continue;
        seen.add(q.orderHash);
        quotes.push(q);
        if (stop.stopAbove !== undefined && q.oddsTick > stop.stopAbove) done = true;
        if (stop.until !== undefined && q.orderHash === stop.until.toLowerCase()) done = true;
      }
      if (done || page.next === null) break;
      after = page.next;
    }
    return { pages, quotes };
  }

  /** The record of one order, or null for the courier's UNKNOWN_ORDER. The record must name the hash asked for. */
  async record(orderHash: Hex): Promise<OrderRecord | null> {
    const { status, body } = await this.get(ROUTES.record, `/v1/orders/${orderHash}`, (s) => s === 200 || s === 404);
    if (status === 404) {
      const refusal = Refusal.safeParse(body);
      if (!refusal.success || refusal.data.code !== 'UNKNOWN_ORDER') throw new CourierUnreadable(ROUTES.record);
      return null;
    }
    const record = readRecord(body);
    if (record === null) throw new CourierUnreadable(ROUTES.record);
    return record;
  }

  /** One POST of an order body. */
  async postOrder(body: string): Promise<PostAnswer> {
    const ex = await this.once('POST', '/v1/orders', body);
    if (ex.kind !== 'answer') return ex;
    if (!ex.json) return { kind: 'unreadable' };
    if (ex.status === 200 || ex.status === 201 || ex.status === 202) {
      const record = readRecord(ex.body);
      return record === null ? { kind: 'unreadable' } : { kind: 'record', status: ex.status, record };
    }
    return refusalOf(ex.status, ex.body);
  }

  /** One POST of a stop of this many orders. */
  async postStop(body: string, asked: number): Promise<StopPostAnswer> {
    const ex = await this.once('POST', '/v1/stops', body);
    if (ex.kind !== 'answer') return ex;
    if (!ex.json) return { kind: 'unreadable' };
    if (ex.status === 200) {
      if (longer(ex.body, 'results', asked)) return { kind: 'over', over: OVER.results(asked) };
      const parsed = StopAnswer.safeParse(ex.body);
      if (!parsed.success) return { kind: 'unreadable' };
      return {
        kind: 'answer',
        account: getAddress(parsed.data.account),
        results: parsed.data.results.map((r) => ({
          orderHash: r.orderHash.toLowerCase() as Hex,
          status: r.status,
          code: r.code,
          handOff: r.handOff !== undefined,
          prose: r.error !== undefined,
        })),
      };
    }
    return refusalOf(ex.status, ex.body);
  }
}

export type Refused = { kind: 'refusal'; status: number; code: string; prose: boolean } | { kind: 'unknown code'; code: string | null } | { kind: 'unreadable' };

/** A refusal's name, the courier's or the contract's: letters, digits and underscores only, so that it can hold no other text; null for anything else. */
const CODE_NAME = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;
export const codeName = (text: string | undefined): string | null => (text !== undefined && CODE_NAME.test(text) ? text : null);

function refusalOf(status: number, body: unknown): Refused {
  if (status < 400) return { kind: 'unreadable' };
  const parsed = Refusal.safeParse(body);
  if (!parsed.success) return { kind: 'unreadable' };
  if (!KNOWN_CODES.has(parsed.data.code)) return { kind: 'unknown code', code: codeName(parsed.data.code) };
  return { kind: 'refusal', status, code: parsed.data.code, prose: parsed.data.error !== undefined };
}

export type PostAnswer = { kind: 'none' } | Over | { kind: 'record'; status: 200 | 201 | 202 | number; record: OrderRecord } | Refused;

export type StopPostAnswer =
  | { kind: 'none' }
  | Over
  | { kind: 'answer'; account: Address; results: Array<{ orderHash: Hex; status: string; code: string | undefined; handOff: boolean; prose: boolean }> }
  | Refused;
