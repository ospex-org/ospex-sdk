import { join } from 'node:path';
import { packNonce, type OspexOrder, type TypedDataSigner } from '@ospex/rules';
import { decodeEventLog, encodeEventTopics, type Address, type Hex } from 'viem';
import { DeadlinePassed, NodeSilent, pause, Unexpected, type Block, type Log, type Node } from './chain.js';
import { Halt, Interrupted, newRunState, type Context, type HeldLock, type Short } from './context.js';
import { codeName, Courier, CourierSilent, CourierUnreadable, ROUTES } from './courier.js';
import { precheck, readStart, STARTED, startedBy } from './game.js';
import { exists, flockLocker, isOwnFile, LOG_SPAN, MINUTE_MS, readPassword, readPaths } from './headless.js';
import { openChain, sameSet } from './open.js';
import { freezeOrder, hashOf, orderDomain, recordIsOurs, serializeOrder, signAndCheck } from './order.js';
import { bareResult, positionOf, resultLine, TAKE_EXIT, UNEXPECTED, type BlockNamed, type CrossNamed, type TakeArgs, type TakeResult, type TakeState } from './pick.js';
import { bettorPrice, decimalDown, highestMeetingTick } from './price.js';
import { commas, Protected, say, usdc } from './render.js';
import { MARKETS_ABI, MATCHING_ABI, SetRefused, type BettingSet } from './set.js';
import { COURIER_SETTING, NODE_SETTING, readSetting } from './settings.js';
import { namedElsewhere, newRecord, readRecordOf, recordedOrder, samePick, saveRecord, withEntry, type TakeEntry, type TakeOutcome, type TakeRecord } from './take-record.js';
import { estimate, filledAt, isTransient, LOT } from './taking.js';
import { keystoresFolder, openSigner, readKeystore, typedSigner } from './unlock.js';
import * as W from './words.js';

/** The settings only `take` reads, by name. */
export const TAKE_SETTINGS = { password: 'OSPEX_TAKE_PASSWORD_FILE', state: 'OSPEX_TAKE_STATE' } as const;
/** How long a run has for all that it reads and waits for, from its start on: the wait for its locks is part of it. */
const RUN_LIMIT = 15 * MINUTE_MS;
/** How long an order can live, in seconds: the matching contract's longest for a bet. */
const ORDER_LIFE = 30n;
/** The wait between two looks at an order on the chain, and before the one identical repeat of a post, in milliseconds. */
const LOOK_EVERY = 2000;
/** The contract's own name for a stake that is less than one lot's price. */
const NOTHING_FITS = 'NothingFits';
/** The refusal's name where the result held a protected value: only its state is then told. */
const WITHHELD = 'WITHHELD';
const T = W.TAKE;

/** An ending with a state of its own; every other error's state follows from the record. */
class Ending {
  constructor(
    readonly state: TakeState,
    readonly refusal: string | null = null,
    readonly short: readonly Short[] = [],
  ) {}
}

interface Settings {
  nodeUrl: string;
  courierUrl: string;
  passwordFile: string;
  folder: string;
}

/** One run: what it was asked, the record as it was last saved, and the result as far as it is known. */
class Run {
  readonly locks: HeldLock[] = [];
  readonly secrets: Protected;
  /** The run's one deadline, on the context's clock. */
  readonly until: number;
  result: TakeResult;
  record: TakeRecord | null = null;

  constructor(
    readonly ctx: Context,
    readonly args: TakeArgs,
    readonly settings: Settings,
  ) {
    this.secrets = new Protected([settings.nodeUrl, settings.courierUrl]);
    this.until = ctx.now() + RUN_LIMIT;
    this.result = asked(args, this.time());
  }

  time(): string {
    return new Date(this.ctx.now()).toISOString();
  }

  /** Whether an order of this decision is recorded whose fate is not proved. */
  get open(): boolean {
    return this.record?.orders.some((entry) => entry.outcome === null) === true;
  }

  /** Saves the record with this order in it. The run holds the order only once it is saved. */
  async save(entry: TakeEntry): Promise<void> {
    const next = withEntry(this.record as TakeRecord, entry);
    await saveRecord(this.settings.folder, next, this.secrets);
    this.record = next;
  }

  /** Saves what is learned after the signature: a failure to save it changes nothing, since the next run reads the chain again. */
  async note(entry: TakeEntry): Promise<void> {
    try {
      await this.save(entry);
    } catch {
      say(this.ctx, T.notNoted);
      this.record = withEntry(this.record as TakeRecord, entry);
    }
  }

  /** Marks the last order's saved ending as told, once its line is written: until then the next run tells it again. */
  async told(): Promise<void> {
    const last = this.record?.orders.at(-1);
    if (last !== undefined && last.outcome !== null && !last.told) await this.note({ ...last, told: true });
  }

  /** A refusal's name as it may be written: null in place of one that holds a protected value. */
  writable(name: string | null): string | null {
    return name !== null && this.secrets.heldIn(name) ? null : name;
  }

  /** Puts an order, and what is known of its fate, in the result. */
  show(entry: TakeEntry, order: OspexOrder): void {
    const { outcome } = entry;
    const filled = outcome?.state === 'filled' ? outcome : null;
    this.result = {
      ...this.result,
      order: { hash: entry.hash as Hex, oddsTick: order.oddsTick, minFill: order.minFill.toString(), expiry: order.expiry.toString(), block: entry.block },
      quote: entry.quote,
      start: entry.start,
      filled: outcome === null ? null : (filled?.filled ?? '0'),
      wins: outcome === null ? null : (filled?.wins ?? '0'),
      odds: filled === null ? null : decimalDown({ num: Number(BigInt(filled.filled) + BigInt(filled.wins)), den: Number(filled.filled) }),
      crosses: filled?.crosses ?? [],
      final: outcome?.final ?? null,
      times: { ...entry.times, ...this.result.times },
    };
  }
}

/** An order whose fate is proved. */
type Settled = TakeEntry & { outcome: TakeOutcome };
const isSettled = (entry: TakeEntry): entry is Settled => entry.outcome !== null;

/** An order with its entry in the record. */
interface Kept {
  order: Readonly<OspexOrder>;
  entry: TakeEntry;
}

const named = (block: Block): BlockNamed => ({ number: block.number.toString(), hash: block.hash, time: block.timestamp.toString() });

/** The result of a run that has only been asked. */
function asked(args: TakeArgs, time: string): TakeResult {
  return { ...bareResult('refused', null), decision: args.decision, game: args.game.toString(), market: args.market, side: args.side, lineTicks: args.lineTicks, stake: args.stake.toString(), times: { asked: time } };
}

/** `take` with its words on stderr: stdout is the result's one line, and nothing else. */
const wordsOnStderr = (ctx: Context): Context => ({ ...ctx, stdout: ctx.stderr });

/** Arguments that are not a pick: the line that says why, and the result. */
export function refuseTake(ctx: Context, line: string): number {
  say(wordsOnStderr(ctx), line);
  ctx.stdout.write(resultLine(bareResult('refused', 'ARGUMENTS')));
  return TAKE_EXIT.refused;
}

/** One run for one decision: its exit code. The result's line is written once, at every ending. */
export async function take(outer: Context, args: TakeArgs): Promise<number> {
  const ctx = wordsOnStderr(outer);
  const settings = readSettings(ctx);
  if (settings === null) {
    outer.stdout.write(resultLine({ ...asked(args, new Date(ctx.now()).toISOString()), refusal: 'SETTINGS' }));
    return TAKE_EXIT.refused;
  }
  const run = new Run(ctx, args, settings);
  let ending: Ending;
  try {
    ending = await decide(run);
  } catch (err) {
    ending = endingOf(run, err);
  }
  const { state, refusal, short } = ending;
  const line = resultLine({ ...run.result, state, refusal, short, times: { ...run.result.times, ended: run.time() } });
  try {
    outer.stdout.write(run.secrets.heldIn(line) ? resultLine(bareResult(state, WITHHELD)) : line);
    await run.told();
  } finally {
    await Promise.allSettled(run.locks.map((lock) => lock.release()));
  }
  return TAKE_EXIT[state];
}

/** The four settings, or null once the first that is missing or malformed is named. */
function readSettings(ctx: Context): Settings | null {
  const node = readSetting(ctx.env, NODE_SETTING);
  const courier = readSetting(ctx.env, COURIER_SETTING);
  const paths = readPaths(ctx.env, [TAKE_SETTINGS.password, TAKE_SETTINGS.state]);
  const bad = !node.ok ? node.line : !courier.ok ? courier.line : typeof paths === 'string' ? paths : null;
  if (bad !== null) say(ctx, bad);
  if (!node.ok || !courier.ok || typeof paths === 'string') return null;
  const [passwordFile, folder] = paths as [string, string];
  return { nodeUrl: node.url, courierUrl: courier.url, passwordFile, folder };
}

/** An error's name and the line that says it: no error's own text is ever printed. */
function nameOf(err: unknown): { name: string; line: string | null } {
  if (err instanceof Halt) return { name: err.refusal ?? UNEXPECTED, line: null };
  if (err instanceof Interrupted) return { name: 'INTERRUPTED', line: T.interrupted };
  if (err instanceof DeadlinePassed) return { name: 'DEADLINE', line: T.deadline };
  if (err instanceof NodeSilent) return { name: 'NODE_SILENT', line: W.X3(err.method) };
  if (err instanceof CourierSilent) return { name: 'COURIER_SILENT', line: W.X3b(err.route) };
  if (err instanceof CourierUnreadable) return { name: 'COURIER_UNREADABLE', line: err.line };
  if (err instanceof SetRefused) return { name: 'SET_REFUSED', line: W.X1(err.check) };
  return { name: UNEXPECTED, line: W.E1 };
}

/** How a run that threw ends: `not known` while an order's fate is not proved, whatever the error was, and at the deadline. */
function endingOf(run: Run, err: unknown): Ending {
  if (err instanceof Ending) return err;
  if (err instanceof Halt && err.refusal === STARTED) {
    say(run.ctx, T.started(run.args.game.toString()));
    return new Ending('started');
  }
  const { name, line } = nameOf(err);
  if (line !== null) say(run.ctx, line);
  if (run.open) say(run.ctx, T.notKnown);
  return new Ending(run.open || err instanceof DeadlinePassed ? 'not known' : 'refused', name, err instanceof Halt ? err.short : []);
}

/** The key, narrowed to typed data, from the keystore and the password file. */
async function openTyped(run: Run): Promise<TypedDataSigner> {
  const { ctx, args, settings, secrets } = run;
  const keystore = await readKeystore(ctx, keystoresFolder(ctx, args.keystores), args.label);
  let password: string;
  try {
    if (!(await isOwnFile(settings.passwordFile))) throw new Unexpected('password file');
    password = await readPassword(settings.passwordFile);
  } catch {
    say(ctx, T.passwordFile(TAKE_SETTINGS.password));
    throw new Halt(1, 'PASSWORD_FILE');
  }
  const opened = await openSigner(keystore, password, secrets);
  if (!opened.ok) {
    say(ctx, opened.wrongPassword ? T.wrongPassword(TAKE_SETTINGS.password, args.label) : W.U6(args.label));
    throw new Halt(1, opened.wrongPassword ? 'WRONG_PASSWORD' : 'KEYSTORE');
  }
  return typedSigner(opened.address, opened.signer);
}

/** The run's locks: its account's, then its decision's, so that one run at a time signs for either. */
async function lockBoth(run: Run, account: Address): Promise<void> {
  const { ctx, args, settings } = run;
  for (const name of [`account-${account}`, `decision-${args.decision}`]) {
    let held: HeldLock | null;
    try {
      held = await (ctx.lock ?? flockLocker)(join(settings.folder, `${name}.lock`), Math.max(0, run.until - ctx.now()));
    } catch {
      say(ctx, T.noLock);
      throw new Halt(1, 'NO_LOCK');
    }
    if (held === null) {
      say(ctx, T.busy);
      throw new Ending('not known', 'ANOTHER_RUN');
    }
    run.locks.push(held);
  }
}

/** The whole run, from its key to its ending. */
async function decide(run: Run): Promise<Ending> {
  const { ctx, args, settings } = run;
  const key = await openTyped(run);
  run.result = { ...run.result, account: key.address };
  if (!(await exists(settings.folder))) {
    say(ctx, T.folder(TAKE_SETTINGS.state));
    throw new Ending('not known', 'STATE_FOLDER');
  }
  await lockBoth(run, key.address);

  const pick = { decision: args.decision, account: key.address, game: args.game.toString(), market: args.market, side: args.side, lineTicks: args.lineTicks, stake: args.stake.toString() };
  const fresh = newRecord(pick);
  const read = await readRecordOf(settings.folder, args.decision);
  if (read === 'unread') {
    say(ctx, T.unread);
    throw new Ending('not known', 'RECORD_UNREADABLE');
  }
  if (read !== null && !samePick(read, fresh)) {
    say(ctx, T.otherPick);
    throw new Ending('refused', 'ANOTHER_PICK');
  }
  run.record = read ?? fresh;
  const kept: Kept[] = [];
  for (const entry of run.record.orders) {
    const order = recordedOrder(run.record, entry);
    if (order === null) {
      say(ctx, T.unread);
      throw new Ending('not known', 'RECORD_UNREADABLE');
    }
    kept.push({ order, entry });
  }
  for (const { entry, order } of kept) {
    if (isSettled(entry) && (entry.outcome.state === 'filled' || !entry.told)) return tell(run, entry, order);
  }

  const { node, set } = await openChain(ctx, settings.nodeUrl, run.until);
  say(ctx, W.G1(set.status, commas(set.readAt.number)));
  for (const { entry, order } of kept) {
    if (entry.outcome !== null) continue;
    const settled = await settle(run, node, entry, order, null);
    if (settled.outcome.state === 'filled') return tell(run, settled, order);
    say(ctx, T.earlier(commas(BigInt(settled.outcome.final.number))));
  }
  run.result = { ...asked(args, run.result.times.asked as string), account: key.address };

  const courier = new Courier(underDeadline(ctx, node), settings.courierUrl);
  sameSet(ctx, await courier.status(), set);
  const built = await build(run, node, set, courier, key.address);
  return place(run, node, set, courier, key, built);
}

/** The context with each request's time cut to what the run has left, so that the courier's answers are under the node's one deadline. */
function underDeadline(ctx: Context, node: Node): Context {
  return {
    ...ctx,
    get timeoutMs() {
      return node.within(ctx.timeoutMs);
    },
  };
}

/**
 * An order's proved ending, saved before anything tells it. With a courier it is this run's own order: an ending that
 * filled nothing takes the courier's name for it, and stays to be told. Without one it is an earlier run's, and this
 * run goes on from it.
 */
async function settle(run: Run, node: Node, entry: TakeEntry, order: OspexOrder, courier: Courier | null): Promise<Settled> {
  run.show(entry, order);
  const fate = await fateOf(run, node, entry, order);
  const times = { ...entry.times, proved: run.time() };
  const unnamed = fate.outcome.state === 'unfilled' && entry.refusal === null;
  const refusal = unnamed && courier !== null ? run.writable(await recordedRefusal(run.ctx, courier, entry.hash as Hex, order)) : entry.refusal;
  const settled: Settled = { ...entry, ...fate, times, refusal, told: courier === null };
  try {
    await run.save(settled);
  } catch {
    say(run.ctx, T.notKept);
    throw new Ending('not known', 'RECORD_NOT_SAVED');
  }
  return settled;
}

/**
 * What became of an order, from the chain alone and under the order's own domain. Filled: its total at a final block,
 * once it can fill no further, with the Crosses that add up to it. Unfilled: a total of zero at a final block at or
 * past its expiry, with no fill ever seen: one that was seen is kept, and a later total below it proves nothing. Until
 * one of the two is shown it is asked again, to the node's deadline.
 */
async function fateOf(run: Run, node: Node, entry: TakeEntry, order: OspexOrder): Promise<{ seen: TakeEntry['seen']; outcome: TakeOutcome }> {
  let { seen } = entry;
  for (;;) {
    try {
      const final = await node.block('finalized');
      const filled = await filledAt(node, entry.domain.verifyingContract, entry.hash as Hex, final);
      const past = final.timestamp >= order.expiry;
      if (filled === 0n && past && seen === null) return { seen, outcome: { state: 'unfilled', final: named(final) } };
      if (filled !== null && filled > 0n && seen === null) {
        seen = { filled: filled.toString(), final: named(final) };
        say(run.ctx, T.seen(commas(final.number), usdc(filled)));
        await run.note({ ...entry, seen });
      }
      if (filled !== null && seen !== null && filled >= BigInt(seen.filled) && (past || order.riskAmount - filled < LOT)) {
        const crosses = await crossesOf(node, entry, order, final);
        const sum = (key: 'filled' | 'wins'): bigint => (crosses ?? []).reduce((total, cross) => total + BigInt(cross[key]), 0n);
        if (crosses !== null && sum('filled') === filled) return { seen, outcome: { state: 'filled', filled: filled.toString(), wins: sum('wins').toString(), crosses, final: named(final) } };
      }
    } catch (err) {
      if (!(err instanceof NodeSilent)) throw err;
    }
    await pause(run.ctx, node.within(LOOK_EVERY));
  }
}

const sameLog = (a: Log, b: Log): boolean => a.address === b.address && a.data === b.data && a.topics.join() === b.topics.join();

/**
 * The order's Crosses up to a final block, from the contract's own logs near the block it was built at. Null when the
 * node refuses them, or when one is not this order's, by its contract, hash, account and market, or is not in a
 * receipt of a block that stands.
 */
async function crossesOf(node: Node, entry: TakeEntry, order: OspexOrder, final: Block): Promise<CrossNamed[] | null> {
  const address = entry.domain.verifyingContract;
  const market = await node.view<bigint>(MARKETS_ABI, entry.markets, 'getMarketId', [order.gameId, order.scorer, order.lineTicks], { hash: final.hash });
  const built = BigInt(entry.block.number);
  const last = built + LOG_SPAN / 2n - 1n;
  const topics = encodeEventTopics({ abi: MATCHING_ABI, eventName: 'Crossed', args: { takingOrderHash: entry.hash as Hex } }) as (Hex | null)[];
  const logs = await node.logs({ address, topics, fromBlock: built - LOG_SPAN / 2n, toBlock: final.number < last ? final.number : last });
  if (logs === 'refused') return null;
  const crosses: CrossNamed[] = [];
  for (const log of logs) {
    const { args } = decodeEventLog({ abi: MATCHING_ABI, eventName: 'Crossed', topics: log.topics as [Hex, ...Hex[]], data: log.data });
    if (log.removed || log.address !== address || args.takingOrderHash.toLowerCase() !== entry.hash || args.taker !== order.account || args.marketId !== market) return null;
    const block = await node.block(log.blockNumber);
    const receipt = await node.receipt(log.transactionHash);
    if (block.hash !== log.blockHash || receipt?.status !== 1 || receipt.blockHash !== log.blockHash || receipt.logs?.some((held) => sameLog(held, log)) !== true) return null;
    crosses.push({ transaction: log.transactionHash, block: named(block), filled: args.totalTakerRisk.toString(), wins: args.totalMakerRisk.toString() });
  }
  return (await node.block(final.number)).hash === final.hash ? crosses : null;
}

/**
 * The checks, the book and the ten fields. The limit is the tightest that meets the best quote on the other side of
 * this line; the minimum fill is the most of the stake that whole lots fill at its price; the expiry is ORDER_LIFE after
 * the block read just before, or the game's written start when that is earlier.
 */
async function build(run: Run, node: Node, set: BettingSet, courier: Courier, account: Address): Promise<Kept> {
  const { ctx, args } = run;
  const scorer = set[args.market];
  const { game, version, floor } = await precheck(ctx, node, set, { id: args.game, scorer, lineTicks: args.lineTicks, account, label: args.label, stake: args.stake, role: 'pick', secrets: run.secrets });
  run.result = { ...run.result, start: game.start.toString() };

  const positionType = positionOf(args.market, args.side);
  const book = await courier.bookPage(args.game, scorer, args.lineTicks, positionType === 0 ? 'B' : 'A', null);
  const best = book.quotes[0];
  if (best === undefined) {
    say(ctx, T.noQuote);
    throw new Ending('no quote');
  }
  const quote = { hash: best.orderHash, oddsTick: best.oddsTick, payable: best.payable.toString(), block: book.readAt };
  run.result = { ...run.result, quote, times: { ...run.result.times, book: run.time() } };
  say(ctx, T.bet(game.away, game.home, args.market, args.side, usdc(args.stake), bettorPrice(best.oddsTick, 'american')));
  const minFill = estimate([{ oddsTick: best.oddsTick, payable: args.stake * LOT }], args.stake).filled;
  if (minFill === 0n) {
    say(ctx, T.nothingFits(usdc(args.stake)));
    throw new Ending('refused', NOTHING_FITS);
  }

  ctx.trace?.('build');
  const latest = await node.block('latest');
  const start = await readStart(node, set, args.game, { hash: latest.hash });
  if (startedBy(start, latest)) throw new Halt(1, STARTED);
  const lifeEnd = latest.timestamp + ORDER_LIFE;
  const order = freezeOrder({
    account,
    gameId: args.game,
    scorer,
    lineTicks: args.lineTicks,
    positionType,
    oddsTick: highestMeetingTick(best.oddsTick),
    riskAmount: args.stake,
    nonce: packNonce(version, 0, floor > latest.timestamp ? floor : latest.timestamp),
    expiry: lifeEnd < start ? lifeEnd : start,
    minFill,
  });
  const hash = hashOf(order, set.matching).toLowerCase();
  const times = { book: run.result.times.book as string, built: run.time() };
  return { order, entry: { order: serializeOrder(order), domain: orderDomain(set.matching), markets: set.markets, hash, quote, block: named(latest), start: start.toString(), times, refusal: null, seen: null, outcome: null, told: false } };
}

/** The order saved, then signed, posted and proved. From the save on, every error but a stop of the run leads to the proof. */
async function place(run: Run, node: Node, set: BettingSet, courier: Courier, key: TypedDataSigner, { order, entry }: Kept): Promise<Ending> {
  const { ctx, args, settings } = run;
  let current: TakeEntry = { ...entry, times: { ...entry.times, saved: run.time() } };
  let shared: boolean;
  try {
    shared = await namedElsewhere(settings.folder, args.decision, entry.hash);
    if (!shared) await run.save(current);
  } catch {
    say(ctx, T.notSaved);
    throw new Ending('refused', 'RECORD_NOT_SAVED');
  }
  if (shared) {
    say(ctx, T.sameOrder);
    throw new Ending('refused', 'SAME_ORDER');
  }
  run.show(current, order);
  ctx.seams?.afterDurable?.('take');

  const mark = (step: string): void => {
    current = { ...current, times: { ...current.times, [step]: run.time() } };
  };
  try {
    const checked = await signAndCheck(ctx, newRunState(), node, set, { typed: key }, args.label, 'take', order, entry.hash as Hex);
    mark('signed');
    current = { ...current, refusal: run.writable(await post(ctx, node, courier, checked.body)) };
    mark('answered');
  } catch (err) {
    if (err instanceof Interrupted || err instanceof DeadlinePassed) throw err;
    const { name, line } = nameOf(err);
    if (line !== null) say(ctx, line);
    current = { ...current, refusal: name };
  }
  await run.note(current);

  return tell(run, await settle(run, node, current, order, courier), order);
}

/** Tells an order's proved ending, as its record holds it. */
function tell(run: Run, entry: Settled, order: OspexOrder): Ending {
  run.show(entry, order);
  const { outcome, refusal } = entry;
  const block = commas(BigInt(outcome.final.number));
  if (outcome.state === 'filled') {
    say(run.ctx, T.filled(usdc(BigInt(outcome.filled)), usdc(BigInt(outcome.wins)), block));
    return new Ending('filled');
  }
  say(run.ctx, T.notFilled(block, refusal));
  return new Ending('not filled', refusal);
}

/** The one POST, with its one identical repeat where the refusal is a passing one: the refusal's name, or null. */
async function post(ctx: Context, node: Node, courier: Courier, body: string): Promise<string | null> {
  ctx.trace?.('post');
  let answer = await courier.postOrder(body);
  if (answer.kind === 'refusal' && isTransient(answer.status, answer.code)) {
    await pause(ctx, node.within(LOOK_EVERY));
    ctx.trace?.('post');
    answer = await courier.postOrder(body);
  }
  if (answer.kind === 'over') {
    say(ctx, W.X11(ROUTES.post, answer.over));
    say(ctx, T.mayBeOnRecord);
  }
  return answer.kind === 'refusal' || answer.kind === 'unknown code' ? answer.code : null;
}

/** The name the courier's record gives for an order that filled nothing, or null: it explains, and decides nothing. An answer over a bound is said. */
async function recordedRefusal(ctx: Context, courier: Courier, hash: Hex, order: OspexOrder): Promise<string | null> {
  try {
    const record = await courier.record(hash);
    if (record === null || !recordIsOurs(record, hash, 'take', order)) return null;
    return codeName(record.verdictCode ?? record.cross?.reason);
  } catch (err) {
    if (err instanceof CourierUnreadable && err.over !== null) say(ctx, err.line);
    if (err instanceof CourierSilent || err instanceof CourierUnreadable || err instanceof DeadlinePassed) return null;
    throw err;
  }
}
