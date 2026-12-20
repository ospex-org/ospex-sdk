// The payout command's world: the example's fake chain with the payout additions, a payout key's keystore and
// password file, a state folder, a tell that records each sentence it is given, and an in-memory lock shared by the
// runs of one test, as runs of separate processes share the lock file. Nothing here reads the real environment.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { keccak256, toBytes, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { Halt, type Context, type Exec, type HeldLock, type Locker, type Seams } from '../src/context.js';
import { run } from '../src/main.js';
import { createState, FILES, newState, type DurableStep, type PayoutState } from '../src/payout-state.js';
import { BETTOR, example, GAME, MAKER, POL, SET, type Example } from './example.js';
import { SOURCE, type ClaimAnswer, type SentTransaction } from './fake-chain.js';
import { keystoreText } from './keystore-maker.js';
import { OUTSTANDING, PayoutFake } from './payout-chain.js';
import { rawSends } from './runs.js';
import { world, type World } from './world.js';

// made up: the keccak256 of the label beside it; it holds nothing on any chain
export const PAYOUT_KEY: Hex = keccak256(toBytes('ospex by-hand fixture payout'));
export const PAYOUT = privateKeyToAccount(PAYOUT_KEY);
export const PAYOUT_LABEL = 'ospex-test-payout';
/** made up: the payout keystore's password, as the password file holds it */
export const PAYOUT_PASSWORD = 'a-made-up-payout-password-for-tests';
/** The cap the tests use unless one sets its own: 2 POL. */
export const TEST_CAP = '2';
/** The deploy block the payout tests' entry names: 21,521 blocks before the example's final block. */
export const PAYOUT_DEPLOY = 98_300_000n;

/** The UTC date of every inclusion block the fixture's mining makes: the head starts at 03:05:00 on it, and each block comes seconds after the one before. */
export const INCLUSION_DAY = '2026-12-02';

/** One sentence given to the tell, with the program and the environment it was given. */
export interface Told {
  file: string;
  input: string;
  env: Record<string, string>;
}

/** One payout run's outcome: its code and screen. */
export interface PayoutRun {
  code: number;
  screen: string;
  world: World;
}

export interface RunOptions {
  seams?: Seams;
  /** Extra settings, or a setting removed by `undefined`. */
  env?: Record<string, string | undefined>;
  /** Called on every wait, after the clock moved. */
  onSleep?: (ms: number) => void;
  /** Called on every write to stdout, after it is kept. */
  onStdout?: (text: string) => void;
  /** Wraps the run's network door: a test holds an answer here. */
  fetch?: (door: typeof fetch) => typeof fetch;
}

export interface PayoutWorld {
  e: Example;
  fake: PayoutFake;
  root: string;
  state: string;
  passwordFile: string;
  tellFile: string;
  told: Told[];
  /** The tell's exit code for a sentence: 0 by default. */
  tellCode: (input: string) => number | null;
  /** The clock every run starts from and moves: one clock across the runs of a test. */
  clock: { ms: number };
  /** The latest run's world, from its start: a test moves the run's own clock here while it runs. */
  active: World | null;
  locks: Set<string>;
  /** The transaction signatures of every run so far: each begun, and each completed. Numbers only. */
  signing: { begun: number; completed: number };
  /** Runs `payout <label> --keystores <folder> ...extra`. */
  payout(extra?: readonly string[], options?: RunOptions): Promise<PayoutRun>;
  /** Runs any argv in the payout world's settings. */
  argv(argv: readonly string[], options?: RunOptions): Promise<PayoutRun>;
  readState(): Promise<PayoutState>;
  /** The record's lines. */
  record(): Promise<string[]>;
  stop(): Promise<void>;
}

/** How a payout world starts: with or without its state, the key's POL, or fresh for --init (no keystore, password or state). */
export interface WorldChoice {
  createState?: boolean;
  pol?: bigint;
  fresh?: boolean;
}

/** The in-memory lock: a path held by a run is refused to another until it is released. */
export function memoryLocker(locks: Set<string>): Locker {
  return async (path) => {
    if (locks.has(path)) return null;
    locks.add(path);
    const lock: HeldLock = { release: async () => void locks.delete(path) };
    return lock;
  };
}

/** The payout world over a fresh example, with the payout key's keystore, password file and a new state. */
export async function payoutWorld(options: WorldChoice = {}): Promise<PayoutWorld> {
  const e = await example();
  e.chain.entry.deployBlock = PAYOUT_DEPLOY;
  const fake = new PayoutFake(e.chain);
  e.chain.account(PAYOUT.address, { pol: options.pol ?? POL / 2n });
  const root = await mkdtemp(join(tmpdir(), 'by-hand-payout-'));
  const state = join(root, 'state');
  const passwordFile = join(root, 'password');
  const tellFile = join(root, 'tell');
  if (options.fresh !== true) {
    await writeFile(passwordFile, `${PAYOUT_PASSWORD}\n`, 'utf8');
    await e.keystores.write(PAYOUT_LABEL, keystoreText(PAYOUT_KEY, PAYOUT_PASSWORD));
  }
  if (options.createState !== false && options.fresh !== true) {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(state, { recursive: true });
    await createState(state, newState(PAYOUT.address));
  }
  const told: Told[] = [];
  const locks = new Set<string>();
  const clock = { ms: Date.UTC(2026, 11, 2, 3, 5, 0) };
  const signing = { begun: 0, completed: 0 };
  const pw: PayoutWorld = {
    e,
    fake,
    root,
    state,
    passwordFile,
    tellFile,
    told,
    tellCode: () => 0,
    clock,
    active: null,
    locks,
    signing,
    payout: (extra = [], o = {}) => pw.argv(['payout', PAYOUT_LABEL, '--keystores', e.keystores.path, ...extra], o),
    argv: async (argv, o = {}) => {
      const env: Record<string, string | undefined> = {
        ...e.env,
        OSPEX_PAYOUT_PASSWORD_FILE: passwordFile,
        OSPEX_PAYOUT_STATE: state,
        OSPEX_PAYOUT_TELL: tellFile,
        OSPEX_PAYOUT_DAY_CAP: TEST_CAP,
        HOME: root,
        PATH: '/usr/bin:/bin',
        ...o.env,
      };
      const seams: Seams = {
        ...o.seams,
        afterTransactionSignature: (serialized) => {
          signing.completed++;
          return o.seams?.afterTransactionSignature?.(serialized) ?? serialized;
        },
      };
      const onTrace = (event: string): void => {
        if (event === 'sign') signing.begun++;
      };
      const w = world({ env, origins: e.origins, typed: [], tty: false, startMs: clock.ms, seams, onTrace, ...(o.onSleep === undefined ? {} : { onSleep: o.onSleep }), ...(o.onStdout === undefined ? {} : { onStdout: o.onStdout }) });
      const exec: Exec = async (file, input, childEnv) => {
        told.push({ file, input, env: childEnv });
        return pw.tellCode(input);
      };
      const ctx: Context = { ...w.ctx, exec, lock: memoryLocker(locks), fetch: o.fetch?.(w.ctx.fetch) ?? w.ctx.fetch };
      pw.active = w;
      const code = await run(argv, ctx);
      clock.ms = w.clock.ms;
      return { code, screen: w.screen(), world: w };
    },
    readState: async () => JSON.parse(await readFile(join(state, FILES.state), 'utf8')) as PayoutState,
    record: async () => {
      try {
        return (await readFile(join(state, FILES.record), 'utf8')).split('\n').filter((l) => l !== '');
      } catch {
        return [];
      }
    },
    stop: async () => {
      await e.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
  return pw;
}

// Through every test of a file that uses this world: no sender ever has two sends that are not yet final.
after(() => {
  console.log(`the most sends of one sender in flight at once in this file: ${OUTSTANDING.most}`);
  assert.ok(OUTSTANDING.most <= 1, `${OUTSTANDING.most} sends of one sender were in flight at once`);
});

/** Runs a test body with a fresh payout world, stopped after. */
export async function withPayout(body: (pw: PayoutWorld) => Promise<void>, options: WorldChoice = {}): Promise<void> {
  const pw = await payoutWorld(options);
  try {
    await body(pw);
  } finally {
    await pw.stop();
  }
}

/** How sends are mined: each a few blocks after the head, and final at the next wait, unless a test holds it. */
export interface PayoutMining {
  status?: (tx: SentTransaction) => 0 | 1;
  /** Whether a mined send is made final at the next wait (true by default). */
  finalize?: () => boolean;
  /** Whether a send is mined at all (true by default): false leaves it pending. */
  include?: (tx: SentTransaction) => boolean;
  /** A second transfer out of the positions contract, to this address, in a claim's receipt. */
  extraTransfer?: Address;
  /** Called after a send is mined. */
  after?: (tx: SentTransaction) => void;
  /** The base fee of each block mining makes. */
  baseFee?: bigint;
  /** Seconds between a mined block and the head before it (10 by default). */
  step?: bigint;
}

/** Mines each send and makes its block final at the next wait; the onSleep to pass to each run. */
export function payoutMining(pw: PayoutWorld, m: PayoutMining = {}): (ms: number) => void {
  const chain = pw.e.chain;
  const mined: bigint[] = [];
  chain.onSend = (tx) => {
    if (m.include !== undefined && !m.include(tx)) return;
    const top = chain.blocks.get(chain.latest)!;
    const b = chain.block(top.number + 5n, top.timestamp + (m.step ?? 10n), m.baseFee);
    chain.head(b.number, b.timestamp);
    pw.fake.mine(tx, b, m.status?.(tx) ?? 1, m.extraTransfer ?? null);
    mined.push(b.number);
    m.after?.(tx);
  };
  return () => {
    const last = mined[mined.length - 1];
    if (last === undefined || chain.finalized >= last) return;
    if (m.finalize !== undefined && !m.finalize()) return;
    const top = chain.blocks.get(chain.latest)!;
    chain.block(last + 7n, top.timestamp + 4n, m.baseFee);
    chain.final(last + 7n, top.timestamp + 4n);
  };
}

/** Market `id` on game 431, open, with its game's status, settling to this outcome. */
export function market(pw: PayoutWorld, id: bigint, settlesTo: number = SOURCE.home, gameStatus: number = SOURCE.scored, game: bigint = GAME): void {
  const g = pw.e.chain.games.get(game);
  if (g !== undefined) {
    g.status = gameStatus;
    if (gameStatus === SOURCE.scored) g.scores = [118, 112];
  }
  pw.e.chain.markets.set(id, { gameId: game, scorer: SET.moneyline, lineTicks: 0, status: SOURCE.open, outcome: SOURCE.none, settlesTo });
}

/**
 * The fixture's record of Tue 12/8 as market 1: the bettor on side A, the maker on side B, filled at the block
 * after the deploy block; game 431 scored for the home team; the bettor's claim pays 20,000 units and the market
 * holds 20,000 for it once settled.
 */
export function tuesday(pw: PayoutWorld): void {
  market(pw, 1n);
  pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: 20_000n });
  pw.fake.held.set(1n, 20_000n);
}

/** The sends the fake received from the payout key. */
export const payoutSends = (pw: PayoutWorld): SentTransaction[] => pw.e.chain.sends.filter((s) => s.from === PAYOUT.address);

/** What every run of a world has signed and sent so far, each counted apart from the others. */
export interface Counts {
  /** Signatures begun: the command counts one before it signs. */
  begun: number;
  /** Signatures completed, whether or not the transaction was then sent. */
  completed: number;
  /** Raw sends that reached the node, whatever it answered. */
  requests: number;
  /** Transactions the fake chain recorded, whoever signed them. */
  sends: number;
}

/** The counts of every run of this world so far. */
export const countsOf = (pw: PayoutWorld): Counts => ({ ...pw.signing, requests: rawSends(pw.e), sends: pw.e.chain.sends.length });

/** A new latest block, 2 blocks and 4 seconds past the head, with no transaction of the fixture in it: its number. */
export function nextHead(pw: PayoutWorld): bigint {
  const chain = pw.e.chain;
  const top = chain.blocks.get(chain.latest)!;
  return chain.head(top.number + 2n, top.timestamp + 4n).number;
}

/** The latest block, and no other, answering a claim's call for this record with `answer`. */
export function answerAtLatest(pw: PayoutWorld, record: string, answer: ClaimAnswer): void {
  pw.e.chain.stage(pw.e.chain.latest, (state) => state.claimAnswers.set(record, answer));
}

/** The code a run stopped by a test ends with: it ends as a stopped process does, with nothing more written or told. */
export const STOPPED = 2;

/**
 * Seams that stop a run after `step` of the first commit whose state moves the payout key's nonce to `nonce`: the
 * commit of the final outcome of the transaction sent with the nonce before it.
 */
export function stopAtNonce(pw: PayoutWorld, step: DurableStep, nonce: number): Seams {
  let closing = false;
  let stopped = false;
  return {
    afterDurable: (s) => {
      if (stopped) return;
      if (s === 'journal') closing = (JSON.parse(readFileSync(join(pw.state, FILES.journal), 'utf8')) as PayoutState).nonce === nonce;
      if (closing && s === step) {
        stopped = true;
        throw new Halt(STOPPED);
      }
    },
  };
}

/**
 * An onStdout that stops a run after the first line it says that matches `pattern`: that line is in the record, and
 * any line after it in the same step is not.
 */
export function stopAfterLine(pattern: RegExp): (text: string) => void {
  let stopped = false;
  return (text) => {
    if (stopped || !pattern.test(text)) return;
    stopped = true;
    throw new Halt(STOPPED);
  };
}

/** The onSleep that mines as payoutMining does, and each final block it makes, in order. */
export interface FinalsMining {
  onSleep: (ms: number) => void;
  finals: bigint[];
}

/** Mines each send as payoutMining does with `m`, and keeps each final block that mining makes. */
export function miningFinals(pw: PayoutWorld, m: PayoutMining = {}): FinalsMining {
  const mine = payoutMining(pw, m);
  const finals: bigint[] = [];
  return {
    finals,
    onSleep: (ms) => {
      mine(ms);
      if (finals.at(-1) !== pw.e.chain.finalized) finals.push(pw.e.chain.finalized);
    },
  };
}

/** A mined send as the fake chain holds it: its inclusion block's time, the first final block that holds it, and its fee. */
export interface MinedSend {
  includedAt: bigint;
  final: bigint;
  fee: bigint;
}

/** A mined send's receipt and blocks, read from the fake chain. */
export function finalOf(pw: PayoutWorld, m: FinalsMining, hash: string): MinedSend {
  const receipt: Record<string, unknown> = pw.e.chain.receipts.get(hash) ?? {};
  const { blockNumber, gasUsed, effectiveGasPrice } = receipt;
  assert.ok(typeof blockNumber === 'string' && typeof gasUsed === 'string' && typeof effectiveGasPrice === 'string', `no receipt for ${hash}`);
  const included = pw.e.chain.blocks.get(BigInt(blockNumber));
  assert.ok(included !== undefined, `no block ${blockNumber}`);
  const final = m.finals.find((f) => f >= included.number);
  assert.ok(final !== undefined, `no final block holds ${hash}`);
  return { includedAt: included.timestamp, final, fee: BigInt(gasUsed) * BigInt(effectiveGasPrice) };
}

export { BETTOR, MAKER, POL, SET, SOURCE, GAME };
