import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, parseAbi, toBytes, toFunctionSelector, toHex, type Address, type Hex } from 'viem';
import type { Context, Locker, Seams } from '../src/context.js';
import { run } from '../src/main.js';
import { bareResult, type TakeResult } from '../src/pick.js';
import type { TakeRecord } from '../src/take-record.js';
import { BETTOR, BETTOR_LABEL, example, GAME, MAKER, PASSWORD, SET, type Example } from './example.js';
import { fakeOrderHash, SOURCE } from './fake-chain.js';
import { record, wireQuote } from './fake-courier.js';
import { PayoutFake, type FakeLog } from './payout-chain.js';
import { memoryLocker } from './payout-world.js';
import type { Reply } from './server.js';
import { world, type World } from './world.js';

const CROSSED = parseAbi(['event Crossed(address indexed courier, bytes32 indexed takingOrderHash, address indexed taker, uint256 marketId, uint256 totalMakerRisk, uint256 totalTakerRisk)']);
const FLOOR = parseAbi(['function getFloor(address account, uint256 gameId, address scorer, int32 lineTicks) view returns (uint96)']);
const LOT = 100n;
/** The matching contract's bound: a bet meets a quote where the two sides' prices of a lot, multiplied, are at most this. */
const MEETING = 10_000n;
/** The seconds the machine's clock is ahead of the chain's head, unless a test sets it: a time taken from the machine is never a block's. */
const CLOCK_AHEAD = 120n;
export const SECOND_MS = 1000;
/** What a quote can pay unless a test says less. */
const DEEP = 1_000_000n;
/** The seconds and blocks the chain's head moves at each wait, and how far the final block is behind it. */
const STEP = { seconds: 10n, blocks: 5n, behind: 2n };
/** The waits of one run that pass as they are asked; each one after them passes a minute, so that a run which learns nothing reaches its deadline soon. */
const PATIENCE = { waits: 30, minute: 60_000 };

export const STAKE = 10_000n;
export const DECISION = 'pistons-bulls-1';

/** One quote of the book: its price, and what one bet could fill against it. */
export interface Offer {
  oddsTick: number;
  payable?: bigint;
}

/** What a run is asked: the pick's arguments, as typed. */
export interface Asked {
  market?: string;
  side?: string;
  line?: number;
  stake?: string;
  decision?: string;
  game?: string;
  label?: string;
}

export interface TakeOptions {
  seams?: Seams;
  /** Extra settings, or a setting removed by `undefined`. */
  settings?: Record<string, string | undefined>;
  onSleep?: (w: World) => void;
  onTrace?: (event: string, w: World) => void;
  /** Called at each call of the signer, before it signs. */
  onSigning?: () => void;
  /** Called once the result's line is written. */
  onStdout?: () => void;
  /** The lock, in place of the one kept in memory. */
  lock?: Locker;
}

/** One run's outcome. */
export interface TakeRun {
  code: number;
  result: TakeResult;
  stderr: string;
  stdout: string;
  world: World;
}

/** The tick of a price that pays back the stake alone: a tick is decimal odds, in hundredths. */
const STAKE_ALONE = 100n;
/** What a tick pays above the stake: a bet puts up this many units for each lot of a quote at it. */
const lotPrice = (tick: unknown): bigint => BigInt(String(tick)) - STAKE_ALONE;

/** One Cross of a stake against a quote, by the matching contract's arithmetic: whole lots, each of `tick - 100` units, as far as both can pay. */
export function crossOf(stake: bigint, offer: Offer): { taker: bigint; maker: bigint } {
  const price = lotPrice(offer.oddsTick);
  const byStake = stake / price;
  const byQuote = (offer.payable ?? DEEP) / LOT;
  const lots = byStake < byQuote ? byStake : byQuote;
  return { taker: lots * price, maker: lots * LOT };
}

/** The values of a Cross's log that are not its topics. */
export function crossedData(market: bigint, amounts: { taker: bigint; maker: bigint }): Hex {
  return encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [market, amounts.maker, amounts.taker]);
}

/** The book's key of one game's quotes at one market, line and side. */
const bookKey = (game: unknown, scorer: unknown, line: unknown, side: 'A' | 'B'): string => [game, scorer, line, side].map(String).join(':');

export class TakeWorld {
  readonly runs: TakeRun[] = [];
  readonly locks = new Set<string>();
  /** Every call of the signer, across the runs: the time of the chain's final block then. */
  readonly signings: bigint[] = [];
  /** The trace lines `sign`, across the runs: what the command says of its signatures, beside what the signer was asked. */
  signLines = 0;
  /** Whether a posted order that the courier's door takes goes to the chain, in a Cross against the book's best quote. */
  crosses = true;
  /** The seconds from the chain's head to the block that holds the next Cross. */
  blockTime = 2n;
  /** Whether the final block moves on with the head. */
  finalizes = true;
  /** The nonce floor by the account, game, scorer and line it is asked for; null leaves the made-up chain's one floor for every market. */
  floorOf: ((asked: readonly [Address, bigint, Address, number]) => bigint) | null = null;
  /** The world of the run under way. */
  active: World | null = null;
  readonly fake: PayoutFake;
  private readonly book = new Map<string, Offer[]>();
  private crossed = 0;
  private clock = 0;
  private onSigning: (() => void) | undefined;

  constructor(
    readonly e: Example,
    readonly root: string,
  ) {
    this.fake = new PayoutFake(e.chain);
    this.setClock(CLOCK_AHEAD);
    const inner = e.chain.intercept!;
    e.chain.intercept = (method, params) => this.floorAnswer(method, params) ?? inner(method, params);
    e.courier.book = (q) => this.page(q);
    e.courier.postOrder = (body, hash) => {
      if (BigInt(String(body.order.expiry)) <= this.now + 1n) return { status: 422, body: { error: 'It can fill in no later block.', code: 'EXPIRED' } };
      if (this.crosses) this.tryCross(hash, body.order);
      return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
    };
  }

  get state(): string {
    return join(this.root, 'state');
  }
  get passwordFile(): string {
    return join(this.root, 'password-file');
  }
  /** The orders posted, as the courier received them. */
  get posted(): Array<Record<string, unknown>> {
    return this.e.courier.orderPosts.map((p) => p.order);
  }
  /** The hash of the order last posted. */
  get lastHash(): Hex {
    return fakeOrderHash(this.posted.at(-1)!);
  }
  /** The latest block's time. */
  get now(): bigint {
    return this.e.chain.blocks.get(this.e.chain.latest)!.timestamp;
  }

  /** Sets the machine's clock, for the next run, this many seconds ahead of the chain's head: below zero, behind it. */
  setClock(ahead: bigint): void {
    this.clock = Number(this.now + ahead) * SECOND_MS;
  }

  /** Keeps one call of the signer, and shows it to the run's test. */
  signerCalled(): void {
    this.signings.push(this.e.chain.blocks.get(this.e.chain.finalized)!.timestamp);
    this.onSigning?.();
  }

  /** Lists quotes on one game, the example's unless another is named, at one market, line and side: side A is home or over, side B away or under. */
  offer(scorer: Address, line: number, side: 'A' | 'B', offers: Offer[], game = GAME): void {
    this.book.set(bookKey(game, scorer, line, side), offers);
  }

  private floorAnswer(method: string, params: unknown[]): { result: Hex } | undefined {
    const { to, data } = (params[0] ?? {}) as { to?: string; data?: Hex };
    if (this.floorOf === null || method !== 'eth_call' || to?.toLowerCase() !== SET.matching.toLowerCase() || !data?.startsWith(toFunctionSelector(FLOOR[0]))) return undefined;
    return { result: encodeFunctionResult({ abi: FLOOR, functionName: 'getFloor', result: this.floorOf(decodeFunctionData({ abi: FLOOR, data }).args) }) };
  }

  /** A Cross of a posted order against the best quote on its own game, which reverts, as the contract does, past the order's limit, at its expiry and when it would fill less than its minimum. */
  tryCross(hash: Hex, order: Record<string, unknown>): void {
    const stake = BigInt(String(order.riskAmount));
    const best = this.book.get(bookKey(order.gameId, order.scorer, order.lineTicks, order.positionType === 0 ? 'B' : 'A'))?.[0];
    if (best === undefined || this.now + this.blockTime >= BigInt(String(order.expiry))) return;
    if (lotPrice(best.oddsTick) * lotPrice(order.oddsTick) > MEETING) return;
    const amounts = crossOf(stake, best);
    if (amounts.taker > 0n && (amounts.taker >= BigInt(String(order.minFill)) || stake - amounts.taker < LOT)) this.cross(hash, amounts);
  }

  private page(q: URLSearchParams): Reply {
    const side = q.get('side') === 'A' ? 'A' : 'B';
    const lineTicks = Number(q.get('lineTicks'));
    const offers = this.book.get(bookKey(q.get('gameId'), q.get('scorer'), lineTicks, side)) ?? [];
    const quotes = offers.map((o, i) =>
      wireQuote({ orderHash: keccak256(toBytes(`quote ${side} ${i}`)), account: MAKER.address, positionType: side === 'A' ? 0 : 1, oddsTick: o.oddsTick, remaining: 1_000_000n, payable: o.payable ?? DEEP, recordNumber: i + 1 }),
    );
    const block = this.e.courier.bookBlock;
    return { status: 200, body: { gameId: q.get('gameId'), market: { scorer: q.get('scorer'), lineTicks }, block, final: block, sides: { [side]: { quotes, next: null } } } };
  }

  /** A posted order, by its hash. */
  private postedAs(hash: Hex): Record<string, unknown> {
    return this.posted.find((o) => fakeOrderHash(o).toLowerCase() === hash.toLowerCase())!;
  }

  /** The number of a posted order's market, which its first fill gives it. */
  private marketOf(hash: Hex, block: bigint): bigint {
    const order = this.postedAs(hash);
    const market = { gameId: BigInt(String(order.gameId)), scorer: order.scorer as Address, lineTicks: Number(order.lineTicks) };
    const found = [...this.e.chain.markets].find(([, m]) => m.gameId === market.gameId && m.scorer === market.scorer && m.lineTicks === market.lineTicks);
    if (found !== undefined) return found[0];
    const id = BigInt(this.e.chain.markets.size) + 1n;
    this.e.chain.changeFrom(block, (state) => void state.markets.set(id, { ...market, status: SOURCE.open, outcome: 0, settlesTo: 0 }));
    return id;
  }

  /** A Cross of an order in the block after the head, which must be before its expiry: its log and its receipt, and its total on the chain from that block on. */
  cross(hash: Hex, amounts: { taker: bigint; maker: bigint }): void {
    const top = this.e.chain.blocks.get(this.e.chain.latest)!;
    const order = this.postedAs(hash);
    assert.ok(top.timestamp + this.blockTime < BigInt(String(order.expiry)), 'the block of a Cross is before its order expires');
    const at = this.e.chain.head(top.number + 1n, top.timestamp + this.blockTime);
    const log: FakeLog = {
      address: SET.matching,
      topics: encodeEventTopics({ abi: CROSSED, args: { courier: SET.relay, takingOrderHash: hash, taker: order.account as Address } }) as Hex[],
      data: crossedData(this.marketOf(hash, at.number), amounts),
      blockNumber: at.number,
      transactionHash: keccak256(toBytes(`cross ${++this.crossed}`)),
      logIndex: 0,
      removed: false,
    };
    this.fake.logs.push(log);
    this.e.chain.receipts.set(log.transactionHash, { transactionHash: log.transactionHash, blockHash: at.hash, blockNumber: toHex(at.number), status: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logs: [log] });
    const key = hash.toLowerCase();
    this.e.chain.changeFrom(at.number, (state) => void state.filledRisk.set(key, (state.filledRisk.get(key) ?? 0n) + amounts.taker));
  }

  /** Moves the head on, and the final block up to a few blocks behind it. */
  advance(): void {
    const { chain } = this.e;
    const top = chain.blocks.get(chain.latest)!;
    chain.head(top.number + STEP.blocks, top.timestamp + STEP.seconds);
    if (this.finalizes) chain.final(top.number + STEP.blocks - STEP.behind, top.timestamp + STEP.seconds - STEP.behind);
  }

  argv(asked: Asked = {}): string[] {
    const { market = 'moneyline', side = 'home', line, stake = '0.01', decision = DECISION, game = GAME.toString(), label = BETTOR_LABEL } = asked;
    return ['take', label, '--game', game, '--market', market, '--side', side, ...(line === undefined ? [] : ['--line-ticks', String(line)]), '--stake', stake, '--decision', decision, '--keystores', this.e.keystores.path];
  }

  take(asked: Asked = {}, options: TakeOptions = {}): Promise<TakeRun> {
    return this.command(this.argv(asked), options);
  }

  /** One run with no terminal and its input closed. */
  async command(argv: readonly string[], options: TakeOptions = {}): Promise<TakeRun> {
    let waits = 0;
    this.onSigning = options.onSigning;
    const w: World = world({
      env: { ...this.e.env, OSPEX_TAKE_PASSWORD_FILE: this.passwordFile, OSPEX_TAKE_STATE: this.state, ...options.settings },
      origins: this.e.origins,
      typed: [],
      tty: false,
      startMs: this.clock,
      ...(options.seams === undefined ? {} : { seams: options.seams }),
      onSleep: () => {
        waits += 1;
        if (waits > PATIENCE.waits) w.clock.ms += PATIENCE.minute;
        this.advance();
        options.onSleep?.(w);
      },
      onTrace: (event) => {
        if (event === 'sign') this.signLines += 1;
        options.onTrace?.(event, w);
      },
      onStdout: () => options.onStdout?.(),
    });
    this.active = w;
    const ctx: Context = { ...w.ctx, lock: options.lock ?? memoryLocker(this.locks) };
    const code = await run(argv, ctx);
    this.clock = w.clock.ms;
    const stdout = w.stdout();
    assert.match(stdout, /^\{[^\n]*\}\n$/, 'stdout is one line of JSON');
    const result = JSON.parse(stdout) as TakeResult;
    assert.deepEqual(Object.keys(result).sort(), Object.keys(bareResult('refused', null)).sort());
    const outcome = { code, result, stderr: w.stderr(), stdout, world: w };
    this.runs.push(outcome);
    return outcome;
  }

  /** Where a decision's record is on the disk. */
  recordPath(decision = DECISION): string {
    return join(this.state, `decision-${decision}.json`);
  }

  /** A decision's record as it is on the disk. */
  async record(decision = DECISION): Promise<TakeRecord> {
    return JSON.parse(await readFile(this.recordPath(decision), 'utf8')) as TakeRecord;
  }
}

/** Runs a body with each call of the keystore's signer seen as it is made: the signer then signs as it would. */
async function watchingSigner(seen: () => void, body: () => Promise<void>): Promise<void> {
  const { signTypedData } = KeystoreSigner.prototype;
  KeystoreSigner.prototype.signTypedData = function (args) {
    seen();
    return signTypedData.call(this, args);
  };
  try {
    await body();
  } finally {
    KeystoreSigner.prototype.signTypedData = signTypedData;
  }
}

/** Runs a test body in a fresh take world whose book offers a home moneyline bet at 191. */
export async function withTake(body: (t: TakeWorld) => Promise<void>): Promise<void> {
  const e = await example();
  const root = await mkdtemp(join(tmpdir(), 'by-hand-take-'));
  const t = new TakeWorld(e, root);
  await mkdir(t.state);
  await writeFile(t.passwordFile, `${PASSWORD}\n`, { encoding: 'utf8', mode: 0o600 });
  t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 191 }]);
  try {
    await watchingSigner(() => t.signerCalled(), () => body(t));
    assert.deepEqual(refused, [], 'no request leaves the fakes');
  } finally {
    await e.stop();
    await rm(root, { recursive: true, force: true });
  }
}

/** The one order the courier received. */
export function onePosted(t: TakeWorld): Record<string, unknown> {
  assert.equal(t.posted.length, 1);
  return t.posted[0]!;
}

/** Holds a run to one that signed nothing, posted nothing and left no order on the record. */
export async function assertNothingSigned(t: TakeWorld, r: TakeRun, state: string, refusal: string | null): Promise<void> {
  assert.deepEqual([r.result.state, r.result.refusal, r.result.order], [state, refusal, null], r.stderr);
  assert.equal(t.signings.length, 0);
  assert.equal(t.posted.length, 0);
  assert.equal((await readdir(t.state)).some((f) => f.endsWith('.json')), false);
}

export { BETTOR, GAME, MAKER, PASSWORD, SET };
