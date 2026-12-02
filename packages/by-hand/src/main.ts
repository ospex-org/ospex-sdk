#!/usr/bin/env node
// The arguments, the dispatch and the exit codes: 0 done, 1 refused or stopped, 2 not known, 130 Ctrl+C.

import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { getAddress, type Address, type Hex } from 'viem';
import { NodeSilent, Node } from './chain.js';
import { Halt, Interrupted, newRunState, type Context, type RunState } from './context.js';
import { Courier, CourierSilent, CourierUnreadable, type CourierSet } from './courier.js';
import { readKeystore, unlock, keystoresFolder, LABEL, type Unlocked } from './keystore.js';
import { parseAmerican, parseDecimal, type Odds, type Typed } from './price.js';
import { canHideTyping } from './prompt.js';
import { commas, say, settingSecrets } from './render.js';
import { CHAIN_ID, ENTRY, readSet, SetRefused, SIGNPOST, type BettingSet } from './set.js';
import { COURIER_SETTING, NODE_SETTING, readSetting } from './settings.js';
import * as W from './words.js';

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
  | { command: 'setup'; label: string; keystores: string | undefined }
  | ({ command: 'quote' } & Priced)
  | ({ command: 'bet' } & Priced)
  | { command: 'record'; hash: Hex; follow: boolean }
  | { command: 'stop'; label: string; hash: Hex; odds: Odds; keystores: string | undefined };

const FLAGS: Record<string, readonly string[]> = {
  setup: ['keystores'],
  quote: ['game', 'team', 'price', 'stake', 'odds', 'keystores'],
  bet: ['game', 'team', 'price', 'stake', 'odds', 'keystores'],
  record: ['follow'],
  stop: ['odds', 'keystores'],
};
const POSITIONALS: Record<string, number> = { setup: 1, quote: 1, bet: 1, record: 1, stop: 2 };
const BOOLEAN = new Set(['follow']);
const HASH = /^0x[0-9a-fA-F]{64}$/;
const UINT256_MAX = 2n ** 256n - 1n;

/** The stake in units, exactly: USDC in steps of 0.0001, above zero. */
export function parseStake(text: string): bigint | null {
  if (!/^[0-9]+(\.[0-9]{1,4})?$/.test(text)) return null;
  const [whole, part = ''] = text.split('.') as [string, string?];
  const units = BigInt(whole) * 1_000_000n + BigInt(part.padEnd(6, '0'));
  return units > 0n && units <= UINT256_MAX ? units : null;
}

export type Parsed = { ok: true; args: Args } | { ok: false; line: string };

/** Every argument, checked before anything is read. */
export function parseArgs(argv: readonly string[]): Parsed {
  const command = argv[0];
  if (command === undefined || !Object.hasOwn(FLAGS, command)) return { ok: false, line: W.A8 };
  const allowed = FLAGS[command] as readonly string[];
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  const missingValue = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i] as string;
    if (token.startsWith('--')) {
      const name = token.slice(2);
      if (!allowed.includes(name) || flags.has(name) || missingValue.has(name)) return { ok: false, line: W.A8 };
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
  if (positionals.length > (POSITIONALS[command] as number)) return { ok: false, line: W.A8 };
  if (missingValue.has('keystores')) return { ok: false, line: W.A8 };
  const text = (name: string): string | undefined => {
    const v = flags.get(name);
    return typeof v === 'string' ? v : undefined;
  };

  if (command === 'record') {
    const hash = positionals[0];
    if (hash === undefined || !HASH.test(hash)) return { ok: false, line: W.A8 };
    return { ok: true, args: { command, hash: hash.toLowerCase() as Hex, follow: flags.get('follow') === true } };
  }

  const label = positionals[0];
  if (label === undefined || !LABEL.test(label)) return { ok: false, line: W.A7 };
  const keystores = text('keystores');

  if (command === 'setup') return { ok: true, args: { command, label, keystores } };

  const oddsText = text('odds');
  if (command === 'stop') {
    const hash = positionals[1];
    if (hash === undefined || !HASH.test(hash)) return { ok: false, line: W.A8 };
    if (missingValue.has('odds') || (oddsText !== undefined && oddsText !== 'american' && oddsText !== 'decimal')) return { ok: false, line: W.A9 };
    return { ok: true, args: { command, label, hash: hash.toLowerCase() as Hex, odds: (oddsText ?? 'american') as Odds, keystores } };
  }

  const gameText = text('game');
  if (gameText === undefined || !/^[0-9]{1,78}$/.test(gameText) || BigInt(gameText) === 0n || BigInt(gameText) > UINT256_MAX) return { ok: false, line: W.A6 };
  const team = text('team');
  if (team !== 'home' && team !== 'away') return { ok: false, line: W.A5 };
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
  const priced: Priced = { label, game: BigInt(gameText), team, typed, odds, stake, keystores };
  return { ok: true, args: command === 'quote' ? { command, ...priced } : { command: 'bet', ...priced } };
}

// ── The signing commands' opening ───────────────────────────────────────

export interface Opened {
  node: Node;
  courier: Courier;
  set: BettingSet;
  key: Unlocked;
  /** The configured addresses and hosts, which no printed text may hold. */
  secrets: string[];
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

/** The courier's set against the signpost's: the first difference is X2. */
export function compareSets(theirs: CourierSet, ours: BettingSet): { field: string; theirs: string; ours: string } | null {
  const plain: Array<[string, string, string]> = [
    ['chainId', BigInt(theirs.chainId).toString(), String(CHAIN_ID)],
    ['entryId', BigInt(theirs.entryId).toString(), ENTRY.toString()],
    ['coinDecimals', String(theirs.coinDecimals), String(ours.coinDecimals)],
  ];
  for (const [field, t, o] of plain) if (t !== o) return { field, theirs: t, ours: o };
  const addresses: Array<[string, string, Address]> = [
    ['signpost', theirs.signpost, SIGNPOST],
    ['core', theirs.core, ours.core],
    ['markets', theirs.markets, ours.markets],
    ['positions', theirs.positions, ours.positions],
    ['matching', theirs.matching, ours.matching],
    ['moneyline', theirs.moneyline, ours.moneyline],
    ['spread', theirs.spread, ours.spread],
    ['total', theirs.total, ours.total],
    ['relay', theirs.relay, ours.relay],
    ['coin', theirs.coin, ours.coin],
    ['games', theirs.games, ours.games],
    ['timelock', theirs.timelock, ours.timelock],
  ];
  for (const [field, t, o] of addresses) {
    if (getAddress(t) !== getAddress(o)) return { field, theirs: getAddress(t), ours: getAddress(o) };
  }
  return null;
}

/**
 * Steps 2 to 9 of a signing command: a terminal, the settings, the chain, the set, the courier's set, the keystore
 * file, the password and the unlock. So the password always comes before anything is built.
 */
export async function openSigning(ctx: Context, label: string, keystoresFlag: string | undefined): Promise<Opened> {
  if (!canHideTyping(ctx)) {
    say(ctx, W.U3);
    throw new Halt(1);
  }
  const [nodeUrl, courierUrl] = settings(ctx, [NODE_SETTING, COURIER_SETTING]) as [string, string];
  const node = new Node(ctx, nodeUrl);
  const courier = new Courier(ctx, courierUrl);
  const secrets = settingSecrets([nodeUrl, courierUrl]);

  const chainId = await node.chainId();
  if (chainId !== BigInt(CHAIN_ID)) {
    say(ctx, W.G3(chainId.toString()));
    throw new Halt(1);
  }
  const set = await readSet(node);
  say(ctx, W.G1(set.status, commas(set.readAt.number)));
  const theirs = await courier.status();
  const difference = compareSets(theirs, set);
  if (difference !== null) {
    say(ctx, W.X2(difference.field, difference.theirs, difference.ours));
    throw new Halt(1);
  }
  say(ctx, W.G2);

  const keystore = await readKeystore(ctx, keystoresFolder(ctx, keystoresFlag), label);
  const key = await unlock(ctx, label, keystore);
  return { node, courier, set, key, secrets };
}

/** The courier alone, for `record`. */
export function openCourier(ctx: Context): Courier {
  const [courierUrl] = settings(ctx, [COURIER_SETTING]) as [string];
  return new Courier(ctx, courierUrl);
}

// ── The run ─────────────────────────────────────────────────────────────

let current: RunState | null = null;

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
    say(ctx, parsed.line);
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
    }
  } catch (err) {
    return ending(ctx, state, err);
  }
}

/** How a command that threw ends: the printed lines, then the code. No error's own text is ever printed. */
export function ending(ctx: Context, state: RunState, err: unknown): number {
  if (err instanceof Halt) return err.code;
  if (err instanceof Interrupted) {
    if (state.waitingForFinality && state.sentTransaction !== null) say(ctx, W.S17(state.sentTransaction));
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
    say(ctx, W.X6(err.route));
    if (state.knownHash !== null) say(ctx, W.X6Read(state.knownHash));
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

async function main(): Promise<void> {
  const controller = new AbortController();
  const ctx = processContext(controller.signal);
  const unexpected = (): void => {
    for (const line of e1Lines(current)) process.stdout.write(`${line}\n`);
    process.exit(2);
  };
  process.on('uncaughtException', unexpected);
  process.on('unhandledRejection', unexpected);
  process.on('SIGINT', () => controller.abort());
  const code = await run(process.argv.slice(2), ctx);
  process.stdout.write('', () => process.exit(code));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) void main();
