// The run's world, passed in: its streams, environment, home folder, clocks and network. main.ts builds the real
// one; tests build a made-up one. Nothing in the commands reads process.env, the real home or the real clock.

import type { Address, Hex } from 'viem';
import type { Environment } from './settings.js';

/** The input stream: a terminal in a real run, a fake one in tests. */
export interface Input {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  setRawMode?(mode: boolean): unknown;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  removeListener(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  removeListener(event: 'end', listener: () => void): unknown;
  resume(): unknown;
  pause(): unknown;
  readonly readableEnded?: boolean;
}

/** An output stream. */
export interface Output {
  readonly isTTY?: boolean;
  /** The descriptor behind a real stream. */
  readonly fd?: number;
  /** `done` is called once the whole text is out, or with the error that kept it back. */
  write(text: string, done?: (err?: Error | null) => void): unknown;
}

/**
 * Test seams. A real run passes none. Each one replaces a value at one named point so a test can show that the
 * guard after that point refuses what it must; none is reachable from the command line or the environment.
 */
export interface Seams {
  /** Replaces an order signature after the rules package's checked signer has returned it. */
  afterOrderSignature?(signature: Hex): Hex;
  /** Replaces the serialized order body after serialization and before its check against the fields shown. */
  afterSerialize?(body: Record<string, unknown>): Record<string, unknown>;
  /** Replaces a signed transaction after signing and before its decode check. */
  afterTransactionSignature?(serialized: Hex): Hex;
  /** Called after each durable step of the payout command's state commit, and after each file that take --init makes: a test stops the run there. */
  afterDurable?(step: string): void;
  /** The recorder's address, in place of the package's own. */
  recorder?: Address;
  /** Replaces an entry's signature after signing and before it is held to its author. */
  afterEntrySignature?(signature: Hex): Hex;
}

/** Runs a program with no arguments, its input on its stdin, in the environment given, for at most `timeoutMs`: its exit code, or null for none. */
export type Exec = (file: string, input: string, env: Record<string, string>, timeoutMs: number) => Promise<number | null>;

/** An exclusive lock held on a file, until it is released or the process ends. */
export interface HeldLock {
  release(): Promise<void>;
}

/** Takes the exclusive lock on a file, waiting up to `waitMs`: the lock, or null when it was still taken. */
export type Locker = (path: string, waitMs: number) => Promise<HeldLock | null>;

export interface Context {
  readonly env: Environment;
  /** The home folder: the keystores' default folder is under it. */
  readonly home: string;
  readonly stdin: Input;
  readonly stdout: Output;
  readonly stderr: Output;
  /** The machine's clock, in milliseconds: only for the times stamped on a record's changes. */
  now(): number;
  /** Waits, ending early (with Interrupted) at Ctrl+C. */
  sleep(ms: number): Promise<void>;
  /** The zone times print in; undefined is the machine's own. */
  readonly timeZone: string | undefined;
  /** Each request's timeout. */
  readonly timeoutMs: number;
  /** Aborted at Ctrl+C. */
  readonly signal: AbortSignal;
  /** The one network door: both the node and the courier are reached through it. */
  readonly fetch: typeof fetch;
  readonly seams?: Seams;
  /** The payout command's tell runner; a child process when absent. */
  exec?: Exec;
  /** The payout command's lock; the system's flock when absent. */
  lock?: Locker;
  /** Non-secret event names, in order, for tests: prompt, unlock, build, read-after-yes, sign, post. */
  trace?(event: string): void;
}

/** What the run has done that changes what it may say: kept for X3, E1 and Ctrl+C. */
export interface RunState {
  /** The validated, locally computed hash of the latest order signed in this run. */
  signedOrder: Hex | null;
  /** An order hash this run has validated: the one X3b and X6 name in their read line. */
  knownHash: Hex | null;
  /** Whether an order POST was attempted in this run. */
  posted: boolean;
  /** Whether the run is following a record: Ctrl+C then prints B18. */
  following: boolean;
  /** The local hash of a transaction whose send was attempted, until it is final: Ctrl+C then prints S17. */
  sentTransaction: Hex | null;
  /** Whether X10 has been printed in this command. */
  proseNoted: boolean;
}

export function newRunState(): RunState {
  return { signedOrder: null, knownHash: null, posted: false, following: false, sentTransaction: null, proseNoted: false };
}

/** What an account can be short of before a bet. */
export type Short = 'balance' | 'allowance' | 'relay';

/** The command has printed what it must, and ends with this code: with a refusal's name, and what is short, where a check has one. */
export class Halt {
  constructor(
    readonly code: number,
    readonly refusal: string | null = null,
    readonly short: readonly Short[] = [],
  ) {}
}

/** Ctrl+C. */
export class Interrupted {
  readonly interrupted = true;
}

/** Throws Interrupted when Ctrl+C has been pressed. */
export function checkInterrupt(ctx: Context): void {
  if (ctx.signal.aborted) throw new Interrupted();
}
