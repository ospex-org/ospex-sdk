#!/usr/bin/env node
// The arguments, the dispatch and the exit codes: 0 done, 1 refused or stopped, 2 not known, 130 Ctrl+C.

import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Hex } from 'viem';
import { NodeSilent, type Node } from './chain.js';
import { Halt, Interrupted, newRunState, type Context, type RunState } from './context.js';
import { Courier, CourierSilent, CourierUnreadable } from './courier.js';
import { SIGN_ENTRY_EXIT, signEntryLine, signEntryRefused, type SignEntryArgs } from './entry-result.js';
import { SEND_ENTRIES_EXIT, sendEntriesLine, sendEntriesUnnamed, type SendEntriesArgs, type SendEntriesResult } from './send-result.js';
import { READ_ENTRIES_EXIT, readEntriesLine, readEntriesRefused, type ReadEntriesArgs } from './read-result.js';
import { readKeystore, unlock, unlockFromFile, keystoresFolder, LABEL, PASSWORD_FLAG, type Unlocked } from './keystore.js';
import { openChain, sameSet } from './open.js';
import type { PayoutArgs, PayoutForm } from './payout.js';
import { bareResult, DECISION, initRefused, isMarket, lineOf, MARKET_SIDES, resultLine, sideOf, TAKE_EXIT, TAKE_INIT_EXIT, UNEXPECTED, type TakeArgs, type TakeInitArgs } from './pick.js';
import { parseAmerican, parseDecimal, type Odds, type Typed } from './price.js';
import { canHideTyping } from './prompt.js';
import { commas, Protected, say } from './render.js';
import { SetRefused, type BettingSet } from './set.js';
import { COURIER_SETTING, NODE_SETTING, readSetting } from './settings.js';
import * as W from './words.js';

export { compareSets } from './open.js';

// ── Arguments ───────────────────────────────────────────────────────────

/** What a quote and a bet are given: --team and --price name the bet, on both. */
export interface Priced {
  label: string;
  game: bigint;
  team: 'home' | 'away';
  typed: Typed;
  odds: Odds;
  stake: bigint;
  keystores: string | undefined;
}

export type Args =
  | { command: 'setup'; label: string; keystores: string | undefined; passwordFile: string | undefined }
  | ({ command: 'quote' } & Priced)
  | ({ command: 'bet' } & Priced)
  | { command: 'record'; hash: Hex; follow: boolean }
  | { command: 'stop'; label: string; hash: Hex; odds: Odds; keystores: string | undefined }
  | { command: 'settle'; label: string; game: bigint; keystores: string | undefined }
  | { command: 'claim'; label: string; game: bigint; team: 'home' | 'away'; keystores: string | undefined }
  | { command: 'approve'; label: string; amount: bigint; keystores: string | undefined; passwordFile: string | undefined }
  | PayoutArgs
  | TakeArgs
  | TakeInitArgs
  | SignEntryArgs
  | SendEntriesArgs
  | ReadEntriesArgs;

const FLAGS: Record<string, readonly string[]> = {
  setup: ['keystores', PASSWORD_FLAG],
  quote: ['game', 'team', 'price', 'stake', 'odds', 'keystores'],
  bet: ['game', 'team', 'price', 'stake', 'odds', 'keystores'],
  record: ['follow'],
  stop: ['odds', 'keystores'],
  settle: ['game', 'keystores'],
  claim: ['game', 'team', 'keystores'],
  payout: ['keystores', 'show', 'clear', 'init'],
  approve: ['keystores', PASSWORD_FLAG],
  take: ['game', 'market', 'side', 'line-ticks', 'stake', 'decision', 'keystores'],
  'sign-entry': ['keystores'],
  'send-entries': ['keystores'],
  'read-entries': ['from'],
};
/** The flags of `take --init`, in place of take's own: none of a pick's. */
const TAKE_INIT_FLAGS: readonly string[] = ['init', 'keystores'];
const POSITIONALS: Record<string, number> = { setup: 1, quote: 1, bet: 1, record: 1, stop: 2, settle: 1, claim: 1, payout: 1, approve: 2, take: 1, 'sign-entry': 2, 'send-entries': Infinity, 'read-entries': 1 };
/**
 * The commands line each command's own argument refusals print: A8 names the first five commands, A10 also names settle, claim and approve;
 * payout's refusals print A10 and then PAYOUT_USAGE; take's print TAKE_USAGE, and TAKE_INIT_USAGE with --init; sign-entry's print SIGN_ENTRY_USAGE, send-entries' SEND_ENTRIES_USAGE, and read-entries' READ_ENTRIES_USAGE.
 */
const COMMANDS_LINE: Record<string, string> = {
  setup: W.A8,
  quote: W.A8,
  bet: W.A8,
  record: W.A8,
  stop: W.A8,
  settle: W.A10,
  claim: W.A10,
  payout: W.A10,
  approve: W.A10,
  take: W.TAKE_USAGE,
  'sign-entry': W.SIGN_ENTRY_USAGE,
  'send-entries': W.SEND_ENTRIES_USAGE,
  'read-entries': W.READ_ENTRIES_USAGE,
};
const BOOLEAN = new Set(['follow', 'show', 'init']);
/** A debt's id as `payout --clear` takes it, or the word halted. */
const CLEAR_ID = /^(halted|settle-[0-9]{1,78}|claim-[0-9]{1,78}-0x[0-9a-fA-F]{40}-[AB])$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
/** A block's number as `read-entries --from` takes it. */
const BLOCK = /^[0-9]{1,15}$/;
const UINT256_MAX = 2n ** 256n - 1n;

/** The stake in units, exactly: USDC in steps of 0.0001, above zero. */
export function parseStake(text: string): bigint | null {
  if (!/^[0-9]+(\.[0-9]{1,4})?$/.test(text)) return null;
  const [whole, part = ''] = text.split('.') as [string, string?];
  const units = BigInt(whole) * 1_000_000n + BigInt(part.padEnd(6, '0'));
  return units > 0n && units <= UINT256_MAX ? units : null;
}

/** USDC's decimal places: an approval's amount has at most this many. */
const USDC_PLACES = 6;
/** An approval's amount as typed: digits, and at most USDC_PLACES of them after one point. */
const APPROVAL_AMOUNT = new RegExp(`^[0-9]+(\\.[0-9]{1,${USDC_PLACES}})?$`);

/** An approval's amount in units, exactly: plain USDC, zero allowed; 'large' above what an approval holds; null otherwise. */
export function parseAmount(text: string): bigint | 'large' | null {
  if (!APPROVAL_AMOUNT.test(text)) return null;
  const [whole, part = ''] = text.split('.') as [string, string?];
  const units = BigInt(whole) * 10n ** BigInt(USDC_PLACES) + BigInt(part.padEnd(USDC_PLACES, '0'));
  return units <= UINT256_MAX ? units : 'large';
}

/** --game: a game's number, above zero and within uint256; or null. */
function gameNumber(text: string | undefined): bigint | null {
  if (text === undefined || !/^[0-9]{1,78}$/.test(text) || BigInt(text) === 0n || BigInt(text) > UINT256_MAX) return null;
  return BigInt(text);
}

/** --team: home or away; or null. */
function teamName(text: string | undefined): 'home' | 'away' | null {
  return text === 'home' || text === 'away' ? text : null;
}

/** Whether the arguments ask for `take --init`: the flag anywhere after `take`. */
function asksInit(argv: readonly string[]): boolean {
  return argv[0] === 'take' && argv.includes('--init');
}

export type Parsed = { ok: true; args: Args } | { ok: false; line: string };

/** Every argument, checked before anything is read. */
export function parseArgs(argv: readonly string[]): Parsed {
  const command = argv[0];
  if (command === undefined || !Object.hasOwn(FLAGS, command)) return { ok: false, line: W.A10 };
  const init = asksInit(argv);
  const usage = init ? W.TAKE_INIT_USAGE : (COMMANDS_LINE[command] as string);
  const allowed = init ? TAKE_INIT_FLAGS : (FLAGS[command] as readonly string[]);
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  const missingValue = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i] as string;
    if (token.startsWith('--')) {
      const name = token.slice(2);
      if (!allowed.includes(name) || flags.has(name) || missingValue.has(name)) return { ok: false, line: usage };
      if (BOOLEAN.has(name)) {
        flags.set(name, true);
        continue;
      }
      const value = argv[i + 1];
      if (value === undefined) {
        missingValue.add(name);
        continue;
      }
      flags.set(name, value);
      i++;
      continue;
    }
    positionals.push(token);
  }
  if (positionals.length > (POSITIONALS[command] as number)) return { ok: false, line: usage };
  if (missingValue.has('keystores') || missingValue.has(PASSWORD_FLAG)) return { ok: false, line: usage };
  const text = (name: string): string | undefined => {
    const v = flags.get(name);
    return typeof v === 'string' ? v : undefined;
  };

  if (command === 'record') {
    const hash = positionals[0];
    if (hash === undefined || !HASH.test(hash)) return { ok: false, line: usage };
    return { ok: true, args: { command, hash: hash.toLowerCase() as Hex, follow: flags.get('follow') === true } };
  }

  if (command === 'read-entries') {
    const entrants = positionals[0];
    const from = text('from');
    if (entrants === undefined || from === undefined || !BLOCK.test(from)) return { ok: false, line: usage };
    return { ok: true, args: { command, entrants, from: BigInt(from) } };
  }

  const label = positionals[0];
  if (label === undefined || !LABEL.test(label)) return { ok: false, line: W.A7 };
  const keystores = text('keystores');
  if (init) return flags.has('init') ? { ok: true, args: { command: 'take --init', label, keystores } } : { ok: false, line: usage };

  if (command === 'sign-entry') {
    const file = positionals[1];
    return file === undefined ? { ok: false, line: usage } : { ok: true, args: { command, label, file, keystores } };
  }
  if (command === 'send-entries') return { ok: true, args: { command, label, files: positionals.slice(1), keystores } };

  const passwordFile = text(PASSWORD_FLAG);
  if (passwordFile !== undefined && !isAbsolute(passwordFile)) return { ok: false, line: W.PAYOUT_SCREEN.path(`--${PASSWORD_FLAG}`) };
  if (command === 'setup') return { ok: true, args: { command, label, keystores, passwordFile } };

  if (command === 'approve') {
    const amountText = positionals[1];
    const amount = amountText === undefined ? null : parseAmount(amountText);
    if (amount === null) return { ok: false, line: W.A11 };
    if (amount === 'large') return { ok: false, line: W.A12 };
    return { ok: true, args: { command, label, amount, keystores, passwordFile } };
  }

  if (command === 'payout') {
    const show = flags.get('show') === true;
    const init = flags.get('init') === true;
    const id = text('clear');
    if (missingValue.has('clear') || (id !== undefined && !CLEAR_ID.test(id))) return { ok: false, line: usage };
    if ([show, init, id !== undefined].filter(Boolean).length > 1) return { ok: false, line: usage };
    const form: PayoutForm = show ? { kind: 'show' } : init ? { kind: 'init' } : id !== undefined ? { kind: 'clear', id } : { kind: 'pass' };
    return { ok: true, args: { command, label, keystores, form } };
  }

  if (command === 'settle' || command === 'claim') {
    const game = gameNumber(text('game'));
    if (game === null) return { ok: false, line: W.A6 };
    if (command === 'settle') return { ok: true, args: { command, label, game, keystores } };
    const team = teamName(text('team'));
    if (team === null) return { ok: false, line: W.A5 };
    return { ok: true, args: { command, label, game, team, keystores } };
  }

  if (command === 'take') {
    if (missingValue.size > 0) return { ok: false, line: usage };
    const game = gameNumber(text('game'));
    if (game === null) return { ok: false, line: W.A6 };
    const market = text('market');
    if (!isMarket(market)) return { ok: false, line: W.TAKE.market };
    const [first, second] = MARKET_SIDES[market];
    const side = sideOf(market, text('side'));
    if (side === null) return { ok: false, line: W.TAKE.side(first, second) };
    const lineTicks = lineOf(market, text('line-ticks'));
    if (lineTicks === null) return { ok: false, line: W.TAKE.line };
    const stake = parseStake(text('stake') ?? '');
    if (stake === null) return { ok: false, line: W.A4 };
    const decision = text('decision');
    if (decision === undefined || !DECISION.test(decision)) return { ok: false, line: W.TAKE.decision };
    return { ok: true, args: { command, label, game, market, side, lineTicks, stake, decision, keystores } };
  }

  const oddsText = text('odds');
  if (command === 'stop') {
    const hash = positionals[1];
    if (hash === undefined || !HASH.test(hash)) return { ok: false, line: usage };
    if (missingValue.has('odds') || (oddsText !== undefined && oddsText !== 'american' && oddsText !== 'decimal')) return { ok: false, line: W.A9 };
    return { ok: true, args: { command, label, hash: hash.toLowerCase() as Hex, odds: (oddsText ?? 'american') as Odds, keystores } };
  }

  const game = gameNumber(text('game'));
  if (game === null) return { ok: false, line: W.A6 };
  const team = teamName(text('team'));
  if (team === null) return { ok: false, line: W.A5 };
  if (missingValue.has('odds') || (oddsText !== undefined && oddsText !== 'american' && oddsText !== 'decimal')) return { ok: false, line: W.A9 };
  const odds: Odds = oddsText === 'decimal' ? 'decimal' : 'american';
  const priceText = text('price');
  let typed: Typed;
  if (odds === 'american') {
    const a = priceText === undefined ? null : parseAmerican(priceText);
    if (a === null) return { ok: false, line: W.A3 };
    typed = { odds, american: a };
  } else {
    const n = priceText === undefined ? null : parseDecimal(priceText);
    if (n === null) return { ok: false, line: W.A3d };
    typed = { odds, hundredths: n };
  }
  const stakeText = text('stake');
  const stake = stakeText === undefined ? null : parseStake(stakeText);
  if (stake === null) return { ok: false, line: W.A4 };
  const priced: Priced = { label, game, team, typed, odds, stake, keystores };
  return { ok: true, args: command === 'quote' ? { command, ...priced } : { command: 'bet', ...priced } };
}

// ── The signing commands' opening ───────────────────────────────────────

export interface Opened {
  node: Node;
  courier: Courier;
  set: BettingSet;
  key: Unlocked;
  /** What no printed text from outside may hold in this run. */
  secrets: Protected;
}

/** The two settings, or A1/A2. */
function settings(ctx: Context, names: ReadonlyArray<typeof NODE_SETTING | typeof COURIER_SETTING>): string[] {
  const out: string[] = [];
  for (const name of names) {
    const read = readSetting(ctx.env, name);
    if (!read.ok) {
      say(ctx, read.line);
      throw new Halt(1);
    }
    out.push(read.url);
  }
  return out;
}

/**
 * Steps 2 to 9 of a signing command: a terminal, the settings, the chain, the set, the courier's set, the keystore
 * file, the password and the unlock. So the password always comes before anything is built. A password file takes the
 * place of the password's prompt and of nothing else: the terminal, where each yes is typed, is needed with it too.
 */
export async function openSigning(ctx: Context, label: string, keystoresFlag: string | undefined, passwordFile?: string): Promise<Opened> {
  if (!canHideTyping(ctx)) {
    say(ctx, W.U3);
    throw new Halt(1);
  }
  const [nodeUrl, courierUrl] = settings(ctx, [NODE_SETTING, COURIER_SETTING]) as [string, string];
  const secrets = new Protected([nodeUrl, courierUrl]);
  const { node, set } = await openChain(ctx, nodeUrl);
  const courier = new Courier(ctx, courierUrl);
  say(ctx, W.G1(set.status, commas(set.readAt.number)));
  sameSet(ctx, await courier.status(), set);

  const keystore = await readKeystore(ctx, keystoresFolder(ctx, keystoresFlag), label);
  const key = passwordFile === undefined ? await unlock(ctx, label, keystore, secrets) : await unlockFromFile(ctx, label, keystore, passwordFile, secrets);
  return { node, courier, set, key, secrets };
}

/** The courier alone, for `record`. */
export function openCourier(ctx: Context): Courier {
  const [courierUrl] = settings(ctx, [COURIER_SETTING]) as [string];
  return new Courier(ctx, courierUrl);
}

// ── The run ─────────────────────────────────────────────────────────────

let current: RunState | null = null;

/** Whether a command is one that sends a transaction. */
function isSender(command: Args['command']): command is W.Sender {
  return command === 'setup' || command === 'settle' || command === 'claim' || command === 'approve';
}

/** What E1 adds: the record to read, or the transaction to reconcile. */
function e1Lines(run: RunState | null): string[] {
  const lines = [W.E1];
  if (run?.posted === true && run.signedOrder !== null) lines.push(W.E1Order(run.signedOrder));
  if (run?.sentTransaction !== null && run?.sentTransaction !== undefined) lines.push(W.E1Transaction(run.sentTransaction));
  return lines;
}

/** Runs one command; its exit code. */
export async function run(argv: readonly string[], ctx: Context): Promise<number> {
  const state = newRunState();
  current = state;
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    if (asksInit(argv)) {
      const { refuseInit } = await import('./take-init.js');
      return refuseInit(ctx, parsed.line);
    }
    if (argv[0] === 'take') {
      const { refuseTake } = await import('./take.js');
      return refuseTake(ctx, parsed.line);
    }
    if (argv[0] === 'sign-entry') {
      const { refuseSignEntry } = await import('./sign-entry.js');
      return refuseSignEntry(ctx, parsed.line);
    }
    if (argv[0] === 'send-entries') {
      const { refuseSendEntries } = await import('./send-entries.js');
      return refuseSendEntries(ctx, parsed.line);
    }
    if (argv[0] === 'read-entries') {
      const { refuseReadEntries } = await import('./read-entries.js');
      return refuseReadEntries(ctx, parsed.line);
    }
    say(ctx, parsed.line);
    if (argv[0] === 'payout' && parsed.line === W.A10) say(ctx, W.PAYOUT_USAGE);
    return 1;
  }
  const args = parsed.args;
  try {
    switch (args.command) {
      case 'setup': {
        const { setup } = await import('./setup.js');
        return await setup(ctx, state, args);
      }
      case 'quote': {
        const { quote } = await import('./quote.js');
        return await quote(ctx, state, args);
      }
      case 'bet': {
        const { bet } = await import('./bet.js');
        return await bet(ctx, state, args);
      }
      case 'record': {
        const { record } = await import('./record.js');
        return await record(ctx, state, args);
      }
      case 'stop': {
        const { stop } = await import('./stop.js');
        return await stop(ctx, state, args);
      }
      case 'settle': {
        const { settle } = await import('./settle.js');
        return await settle(ctx, state, args);
      }
      case 'claim': {
        const { claim } = await import('./claim.js');
        return await claim(ctx, state, args);
      }
      case 'payout': {
        const { payout } = await import('./payout.js');
        return await payout(ctx, args);
      }
      case 'approve': {
        const { approve } = await import('./approve.js');
        return await approve(ctx, state, args);
      }
      case 'take': {
        const { take } = await import('./take.js');
        return await take(ctx, args);
      }
      case 'take --init': {
        const { takeInit } = await import('./take-init.js');
        return await takeInit(ctx, args);
      }
      case 'sign-entry': {
        const { signEntry } = await import('./sign-entry.js');
        return await signEntry(ctx, args);
      }
      case 'send-entries': {
        const { sendEntries } = await import('./send-entries.js');
        return await sendEntries(ctx, args);
      }
      case 'read-entries': {
        const { readEntries } = await import('./read-entries.js');
        return await readEntries(ctx, args);
      }
    }
  } catch (err) {
    return ending(ctx, state, err, args.command);
  }
}

/** The line that names the record to read after an unreadable answer: once an order was posted, a refused answer says that the order may be on record. */
function readNext(state: RunState, err: CourierUnreadable, command: Args['command']): (hash: Hex) => string {
  if (err.over === null || !state.posted) return W.X6Read;
  return command === 'quote' ? W.Q21 : W.B22;
}

/**
 * How a command that threw ends: the printed lines, then the code. No error's own text is ever printed. `command` is
 * the one that ran: a command that sent a transaction is named in S17.
 */
export function ending(ctx: Context, state: RunState, err: unknown, command: Args['command']): number {
  if (err instanceof Halt) return err.code;
  if (err instanceof Interrupted) {
    if (state.sentTransaction !== null && isSender(command)) say(ctx, W.S17(state.sentTransaction, command));
    else if ((state.posted || state.following) && state.knownHash !== null) say(ctx, W.B18(state.knownHash));
    return 130;
  }
  if (err instanceof NodeSilent) {
    say(ctx, W.X3(err.method));
    if (state.signedOrder !== null) say(ctx, W.E1Order(state.signedOrder));
    if (state.sentTransaction !== null) say(ctx, W.E1Transaction(state.sentTransaction));
    return 1;
  }
  if (err instanceof CourierSilent) {
    say(ctx, W.X3b(err.route));
    if (state.knownHash !== null) say(ctx, W.X3bRead(state.knownHash));
    return 2;
  }
  if (err instanceof CourierUnreadable) {
    say(ctx, err.line);
    if (state.knownHash !== null) say(ctx, readNext(state, err, command)(state.knownHash));
    return 2;
  }
  if (err instanceof SetRefused) {
    say(ctx, W.X1(err.check));
    return 1;
  }
  for (const line of e1Lines(state)) say(ctx, line);
  return 2;
}

// ── The process ─────────────────────────────────────────────────────────

/** The real world: this process's streams, environment, home and clock. */
export function processContext(signal: AbortSignal): Context {
  return {
    env: process.env,
    home: homedir(),
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    now: () => Date.now(),
    sleep: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done(): void {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        signal.addEventListener('abort', done, { once: true });
      }),
    timeZone: undefined,
    timeoutMs: 10_000,
    signal,
    fetch: globalThis.fetch,
  };
}

/** The result of a `send-entries` that an uncaught error ends. */
function uncaughtSend(argv: readonly string[]): SendEntriesResult {
  const parsed = parseArgs(argv);
  return sendEntriesUnnamed(UNEXPECTED, parsed.ok && parsed.args.command === 'send-entries' ? parsed.args.files.length : 0);
}

/** The result's line and the exit code of a command with nobody there that an uncaught error ends; null for any other command. */
function uncaughtResult(argv: readonly string[]): { line: string; code: number } | null {
  if (asksInit(argv)) return { line: resultLine(initRefused(UNEXPECTED)), code: TAKE_INIT_EXIT.refused };
  if (argv[0] === 'take') return { line: resultLine(bareResult('not known', UNEXPECTED)), code: TAKE_EXIT['not known'] };
  if (argv[0] === 'sign-entry') return { line: signEntryLine(signEntryRefused(UNEXPECTED)), code: SIGN_ENTRY_EXIT.refused };
  if (argv[0] === 'send-entries') return { line: sendEntriesLine(uncaughtSend(argv)), code: SEND_ENTRIES_EXIT.stopped };
  if (argv[0] === 'read-entries') return { line: readEntriesLine(readEntriesRefused(UNEXPECTED)), code: READ_ENTRIES_EXIT.refused };
  return null;
}

async function main(): Promise<void> {
  const controller = new AbortController();
  const ctx = processContext(controller.signal);
  const argv = process.argv.slice(2);
  const uncaught = uncaughtResult(argv);
  const headless = uncaught !== null;
  let answered = false;
  const unexpected = (): void => {
    if (answered) return;
    if (uncaught !== null) process.stdout.write(uncaught.line);
    for (const line of e1Lines(current)) (headless ? process.stderr : process.stdout).write(`${line}\n`);
    process.exit(uncaught?.code ?? 2);
  };
  process.on('uncaughtException', unexpected);
  process.on('unhandledRejection', unexpected);
  process.on('SIGINT', () => controller.abort());
  if (headless) process.on('SIGTERM', () => controller.abort());
  const code = await run(argv, ctx);
  answered = headless;
  process.stdout.write('', () => process.exit(code));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) void main();
