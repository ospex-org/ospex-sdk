// `bet`: one taking order, against the book. Its limit is the step at or below the typed price; its expiry is the
// time of the block read after the yes, plus 30 seconds, exactly. A new signature is offered only for the refusals
// listed below, and only after a read-only proof on a final block that the refused bet cannot fill.

import { packNonce, type OspexOrder } from '@ospex/rules';
import type { Hex } from 'viem';
import { pause, Unexpected } from './chain.js';
import { Halt, type Context, type RunState } from './context.js';
import type { BookQuote, Courier, OrderRecord } from './courier.js';
import { precheck } from './game.js';
import type { Args, Opened } from './main.js';
import { openSigning } from './main.js';
import { freezeOrder, hashOf, recordIsOurs, signAndCheck } from './order.js';
import { betLimit, bettorPrice, highestMeetingTick, typedText, typeToTake } from './price.js';
import { promptYes } from './prompt.js';
import { commas, dayTime, dayTimeSeconds, field, machineTime, noteProse, say, timeSecondsZone, usdc } from './render.js';
import { MATCHING_ABI } from './set.js';
import * as W from './words.js';

type BetArgs = Extract<Args, { command: 'bet' }>;

/** The door's transient refusals, by status: the one identical repeat after two seconds is allowed for these only. */
const TRANSIENT: ReadonlyMap<number, ReadonlySet<string>> = new Map([
  [429, new Set(['RATE_LIMIT_EXCEEDED'])],
  [503, new Set(['QUEUE_FULL', 'NOT_TAKING_BETS', 'NODE_UNUSABLE', 'CHAIN_UNREACHABLE'])],
]);
export const isTransient = (status: number, code: string): boolean => TRANSIENT.get(status)?.has(code) === true;

/** The refusals of a bet's clock that allow a new signature once proved. */
const CLOCK_CODES: ReadonlySet<string> = new Set(['EXPIRY_TOO_FAR', 'EXPIRED']);

/** A not-sent Cross allows a new signature only for these reasons, closed before the hand-off gate. */
const BEFORE_THE_GATE: ReadonlySet<string> = new Set(['STOPPED_AT_GATE', 'COURIER_RESTARTED']);

/** Record and Cross states that show the bet may have reached the chain. */
const MAY_HAVE_SENT: ReadonlySet<string> = new Set(['unknown', 'sent', 'pending', 'confirmed', 'reverted', 'expired unmined', 'replaced']);

/**
 * What this invocation has seen that makes a new signature unsafe. It is never cleared: a later record that looks
 * eligible cannot erase it.
 */
export interface History {
  maySent: boolean;
}

/** Marks the history from one record: a transaction hash, a hand-off, an answer, or a state past the gate. */
export function observe(record: OrderRecord, history: History): void {
  if (MAY_HAVE_SENT.has(record.state)) history.maySent = true;
  const cross = record.cross;
  if (cross !== null && cross !== undefined) {
    if (MAY_HAVE_SENT.has(cross.state) || cross.handOffs > 0 || cross.txHash !== undefined || cross.answered) history.maySent = true;
  }
}

/** Whether an ended record, on its own, is one a new signature may follow (after the final-block proof). */
export function endedEligible(record: OrderRecord): boolean {
  const cross = record.cross;
  if (record.state === 'refused') return cross === null && record.verdictCode !== undefined && CLOCK_CODES.has(record.verdictCode);
  if (record.state === 'lapsed') return cross === null;
  if (record.state === 'not sent') {
    return (
      cross !== null &&
      cross !== undefined &&
      cross.state === 'not sent' &&
      cross.handOffs === 0 &&
      cross.txHash === undefined &&
      !cross.answered &&
      cross.reason !== undefined &&
      BEFORE_THE_GATE.has(cross.reason)
    );
  }
  return false;
}

export interface Estimate {
  /** The taker's stake the arithmetic fills, in units. */
  filled: bigint;
  /** What that fill wins, in units. */
  win: bigint;
  /** The highest tick filled against, or null when nothing fills. */
  worstTick: number | null;
}

/**
 * The book arithmetic, in the listed order: at each meeting quote, whole lots of (tick − 100) taker units against 100
 * maker units, bounded by the quote's payable and the stake left. A quote whose fill would be under 100 units is
 * skipped; the walk ends when less than 100 units are left or the quotes end. A provisional estimate, not the
 * courier's own walk: its other checks can reduce the fill.
 */
export function estimate(quotes: readonly Pick<BookQuote, 'oddsTick' | 'payable'>[], stake: bigint): Estimate {
  let left = stake;
  let filled = 0n;
  let win = 0n;
  let worstTick: number | null = null;
  for (const q of quotes) {
    if (left < 100n) break;
    const per = BigInt(q.oddsTick - 100);
    const byPayable = q.payable / 100n;
    const byStake = left / per;
    const lots = byPayable < byStake ? byPayable : byStake;
    const risk = lots * per;
    if (risk < 100n) continue;
    filled += risk;
    win += lots * 100n;
    left -= risk;
    worstTick = worstTick === null || q.oddsTick > worstTick ? q.oddsTick : worstTick;
  }
  return { filled, win, worstTick };
}

type Outcome = { kind: 'done'; code: number } | { kind: 'replace'; hash: Hex; expiry: bigint };
const done = (code: number): Outcome => ({ kind: 'done', code });

export async function bet(ctx: Context, run: RunState, args: BetArgs): Promise<number> {
  const opened = await openSigning(ctx, args.label, args.keystores);
  const history: History = { maySent: false };
  let replacement = false;
  for (;;) {
    const outcome = await oneBet(ctx, run, opened, args, replacement, history);
    if (outcome.kind === 'done') return outcome.code;
    await proveUnfilled(ctx, opened, outcome.hash, outcome.expiry);
    // The proved bet is over: until the new one is signed and posted, no line names it or any hash as posted.
    run.posted = false;
    run.signedOrder = null;
    run.knownHash = null;
    replacement = true;
  }
}

async function oneBet(ctx: Context, run: RunState, opened: Opened, args: BetArgs, replacement: boolean, history: History): Promise<Outcome> {
  const { node, courier, set, key, secrets } = opened;
  const pre = await precheck(ctx, node, set, { id: args.game, account: key.address, label: args.label, stake: args.stake, role: 'take', secrets });
  const game = pre.game;
  ctx.trace?.('build');

  const limit = betLimit(args.typed);
  const highest = highestMeetingTick(limit);
  // Side A (0) is home and side B (1) is away. The bet holds its own team; the quotes it meets hold the other.
  const positionType: 0 | 1 = args.team === 'home' ? 0 : 1;
  const side = args.team === 'home' ? 'B' : 'A';
  const team = args.team === 'home' ? game.home : game.away;

  const { pages, quotes } = await courier.readSide(game.id, set.moneyline, side, { stopAbove: highest });
  if (quotes.length === 0) {
    say(ctx, W.K8b(team));
    throw new Halt(1);
  }
  const meeting = quotes.filter((q) => q.oddsTick <= highest);
  if (meeting.length === 0) {
    const lowest = quotes.reduce((a, q) => (q.oddsTick < a ? q.oddsTick : a), quotes[0]!.oddsTick);
    say(ctx, W.K8(team, typedText(args.typed), bettorPrice(lowest, args.odds), typeToTake(lowest, args.odds)));
    throw new Halt(1);
  }
  const best = quotes[0]!;
  const bestPage = pages.find((p) => p.quotes.some((q) => q.orderHash === best.orderHash))!;
  const est = estimate(meeting, args.stake);
  const takeTick = est.worstTick ?? meeting[0]!.oddsTick;
  const rest = args.stake - est.filled;

  say(ctx, '');
  say(ctx, W.B1);
  say(ctx, W.Q2(game.id.toString(), game.league, game.away, game.home));
  say(ctx, W.Q3(dayTime(ctx, game.start)));
  say(ctx, W.B2(team, args.team, typedText(args.typed)));
  say(ctx, W.B3(usdc(args.stake), args.label));
  say(ctx, W.B4(commas(bestPage.block), bettorPrice(best.oddsTick, args.odds), usdc(best.payable)));
  say(ctx, W.B20(bettorPrice(takeTick, args.odds)));
  say(ctx, W.B21(bettorPrice(highest, args.odds)));
  say(ctx, W.B5(usdc(est.filled), usdc(est.win), team));
  if (rest > 0n) say(ctx, W.B5Rest(usdc(rest)));
  say(ctx, W.B6);
  say(ctx, W.B7);
  say(ctx, '');
  say(ctx, field('account', key.address));
  say(ctx, field('gameId', game.id.toString()));
  say(ctx, field('scorer', `${set.moneyline} (moneyline)`));
  say(ctx, field('lineTicks', '0'));
  say(ctx, field('positionType', `${positionType} (${args.team})`));
  say(ctx, field('oddsTick', String(limit)));
  say(ctx, field('riskAmount', `${args.stake} (${usdc(args.stake)} USDC)`));
  say(ctx, field('nonce', W.B7fNonce));
  say(ctx, field('expiry', W.B7fExpiry));
  say(ctx, field('minFill', '0'));
  say(ctx, '');

  if (!(await promptYes(ctx, ctx.stdout, replacement ? W.B16 : W.B8))) {
    say(ctx, W.Q11);
    throw new Halt(1);
  }

  // After the yes, with no pause and no prompt between the steps.
  ctx.trace?.('read-after-yes');
  const latest = await node.block('latest');
  const orderNumber = pre.floor > latest.timestamp ? pre.floor : latest.timestamp;
  const expiry = latest.timestamp + 30n;
  const order: Readonly<OspexOrder> = freezeOrder({
    account: key.address,
    gameId: game.id,
    scorer: set.moneyline,
    lineTicks: 0,
    positionType,
    oddsTick: limit,
    riskAmount: args.stake,
    nonce: packNonce(pre.version, 0, orderNumber),
    expiry,
    minFill: 0n,
  });
  const hash = hashOf(order, set.matching);
  say(ctx, W.B9(commas(latest.number), dayTimeSeconds(ctx, latest.timestamp), timeSecondsZone(ctx, expiry), expiry.toString()));
  say(ctx, field('nonce', `${order.nonce} (version ${pre.version}, grant 0, order number ${orderNumber})`));
  say(ctx, field('expiry', expiry.toString()));
  say(ctx, field('order hash', hash));

  const checked = await signAndCheck(ctx, run, node, set, key, args.label, 'take', order, hash);
  return post(ctx, run, courier, checked.body, hash, order, history);
}

/** The POST, its one identical repeat where allowed, and what each answer leads to. */
async function post(ctx: Context, run: RunState, courier: Courier, body: string, hash: Hex, order: Readonly<OspexOrder>, history: History): Promise<Outcome> {
  ctx.trace?.('post');
  run.posted = true;
  let answer = await courier.postOrder(body);
  let repeated = false;
  if (answer.kind === 'refusal' && isTransient(answer.status, answer.code)) {
    if (answer.prose) noteProse(ctx, run);
    await pause(ctx, 2000);
    ctx.trace?.('post');
    answer = await courier.postOrder(body);
    repeated = true;
  }
  switch (answer.kind) {
    case 'none':
      say(ctx, W.B17(hash));
      return done(2);
    case 'unreadable':
    case 'unknown code':
      say(ctx, W.X6('POST /v1/orders'));
      say(ctx, W.X6Read(hash));
      return done(2);
    case 'refusal': {
      say(ctx, W.B13Code(answer.code));
      say(ctx, W.B13Proof);
      if (answer.prose) noteProse(ctx, run);
      const eligible = CLOCK_CODES.has(answer.code) || (repeated && isTransient(answer.status, answer.code));
      if (!eligible || history.maySent) return done(1);
      // A door refusal is proved only by the courier then holding no record of the order.
      const record = await courier.record(hash);
      if (record === null) return { kind: 'replace', hash, expiry: order.expiry };
      if (!recordIsOurs(record, hash, 'take', order)) {
        say(ctx, W.X4(hash));
        return done(2);
      }
      return follow(ctx, run, courier, hash, order, record, history, true);
    }
    case 'record':
      break;
  }
  const record = answer.record;
  if (!recordIsOurs(record, hash, 'take', order)) {
    say(ctx, W.X4(hash));
    return done(2);
  }
  if (answer.status === 202 && record.state === 'queued') say(ctx, W.B10Queued);
  else if (answer.status === 200) say(ctx, W.B10Had(record.state));
  else {
    say(ctx, W.X6('POST /v1/orders'));
    say(ctx, W.X6Read(hash));
    return done(2);
  }
  if (record.prose) noteProse(ctx, run);
  return follow(ctx, run, courier, hash, order, record, history, true);
}

const TURN_WORDS = { waiting: 'waiting its turn', checking: 'being checked', sending: 'being signed and handed to the chain' } as const;

/** One B11 line, rendered from the record's checked fields only. */
export function changeLine(ctx: Context, record: OrderRecord): string {
  const time = machineTime(ctx, ctx.now());
  if (record.state === 'queued' && record.turn !== undefined) return W.B11Queued(time, TURN_WORDS[record.turn]);
  return W.B11(time, record.state);
}

/** What one record's change is keyed on: its state, its turn, its verdict's code and its Cross's state. */
export function changeKey(record: OrderRecord): string {
  return [record.state, record.turn ?? '', record.verdictCode ?? '', record.cross?.state ?? ''].join('|');
}

/** A bet's end, or null while it is not over. */
export function betEnd(state: string): 'confirmed' | 'unknown' | 'ended' | null {
  if (state === 'confirmed') return 'confirmed';
  if (state === 'unknown') return 'unknown';
  if (['reverted', 'expired unmined', 'replaced', 'not sent', 'refused', 'lapsed', 'stopped'].includes(state)) return 'ended';
  return null;
}

/**
 * Reads the bet's record every two seconds and prints each change, until it ends. A read that fails both of its
 * requests, an unreadable answer or a record that is not this order's stops the command (exit 2); none of them
 * allows a repeat of the POST or a new signature.
 */
export async function follow(
  ctx: Context,
  run: RunState,
  courier: Courier,
  hash: Hex,
  order: Readonly<OspexOrder>,
  first: OrderRecord,
  history: History,
  mayReplace: boolean,
): Promise<Outcome> {
  run.following = true;
  run.knownHash = hash;
  let last = '';
  let record = first;
  for (;;) {
    observe(record, history);
    if (record.prose) noteProse(ctx, run);
    const key = changeKey(record);
    if (key !== last) {
      say(ctx, changeLine(ctx, record));
      last = key;
    }
    const end = betEnd(record.state);
    if (end === 'confirmed') {
      say(ctx, W.B12(record.state));
      run.following = false;
      return done(0);
    }
    if (end === 'unknown') {
      say(ctx, W.B19(hash));
      run.following = false;
      return done(2);
    }
    if (end === 'ended') {
      say(ctx, W.B12(record.state));
      run.following = false;
      if (!mayReplace || history.maySent || !endedEligible(record)) return done(1);
      say(ctx, record.state === 'refused' ? W.B13Code(record.verdictCode as string) : W.B13State(record.state));
      say(ctx, W.B13Proof);
      return { kind: 'replace', hash, expiry: order.expiry };
    }
    await pause(ctx, 2000);
    const next = await courier.record(hash);
    if (next === null) throw new Unexpected('the record is gone');
    if (!recordIsOurs(next, hash, 'take', order)) {
      say(ctx, W.X4(hash));
      return done(2);
    }
    record = next;
  }
}

/**
 * The read-only proof before a new signature: a final block at or past the refused bet's expiry, its filled amount
 * read at that block's own hash, and the block's hash read again. A changed block starts the proof over; a nonzero
 * fill stops (X5). Waits without a timer.
 */
async function proveUnfilled(ctx: Context, opened: Opened, hash: Hex, expiry: bigint): Promise<void> {
  const { node, set } = opened;
  say(ctx, W.B14(timeSecondsZone(ctx, expiry)));
  for (;;) {
    const final = await node.block('finalized');
    if (final.timestamp < expiry) {
      await pause(ctx, 2000);
      continue;
    }
    const filled = BigInt(await node.view<bigint>(MATCHING_ABI, set.matching, 's_filledRisk', [hash], { hash: final.hash }));
    const again = await node.block(final.number);
    if (again.hash !== final.hash) continue;
    if (filled !== 0n) {
      say(ctx, W.X5(commas(final.number), usdc(filled)));
      throw new Halt(1);
    }
    say(ctx, W.B15(commas(final.number), timeSecondsZone(ctx, final.timestamp), usdc(0n)));
    return;
  }
}
