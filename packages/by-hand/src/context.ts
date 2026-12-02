// The run's world, passed in: its streams, environment, home folder, clocks and network. main.ts builds the real
// one; tests build a made-up one. Nothing in the commands reads process.env, the real home or the real clock.

import type { Hex } from 'viem';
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
  write(text: string): unknown;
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
  /** Replaces a signed set-up transaction after signing and before its decode check. */
  afterTransactionSignature?(serialized: Hex): Hex;
}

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
  /** The local hash of a set-up transaction whose send was attempted, until it is final. */
  sentTransaction: Hex | null;
  /** Whether a send is waiting for finality: Ctrl+C then prints S17. */
  waitingForFinality: boolean;
  /** Whether X10 has been printed in this command. */
  proseNoted: boolean;
}

export function newRunState(): RunState {
  return { signedOrder: null, knownHash: null, posted: false, following: false, sentTransaction: null, waitingForFinality: false, proseNoted: false };
}

/** The command has printed what it must, and ends with this code. */
export class Halt {
  constructor(readonly code: number) {}
}

/** Ctrl+C. */
export class Interrupted {
  readonly interrupted = true;
}

/** Throws Interrupted when Ctrl+C has been pressed. */
export function checkInterrupt(ctx: Context): void {
  if (ctx.signal.aborted) throw new Interrupted();
}
