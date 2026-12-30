// A made-up world for one command: a fake terminal, captured streams, an injected clock, an isolated home, an explicit
// environment and a guarded network door. Nothing here reads process.env, the real home or the real clock.

import { guardedFetch } from './guard.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context, Input, Output, Seams } from '../src/context.js';
import { run } from '../src/main.js';

/** One event of the screen, with the stream it came on. Hidden input is never recorded. */
export interface ScreenEvent {
  stream: 'stdout' | 'stderr' | 'stdin';
  text: string;
}

/** What the person types: a line, or Ctrl+C. */
export type Typed = string | { ctrlC: true };

/** One of the three things that hidden typing needs of a terminal. */
export type TerminalPart = 'stdin.isTTY' | 'stderr.isTTY' | 'stdin.setRawMode';

/** A fake terminal. In raw mode (the hidden prompt) the typed line is not echoed; otherwise it is. */
export class Terminal implements Input {
  readonly isTTY = true;
  isRaw = false;
  /** How many lines were read while hidden. */
  hiddenReads = 0;
  private readonly data = new Set<(chunk: Buffer | string) => void>();
  private readonly end = new Set<() => void>();
  private readonly queue: Typed[];

  constructor(
    private readonly events: ScreenEvent[],
    typed: readonly Typed[],
    private readonly interrupt: () => void,
  ) {
    this.queue = [...typed];
  }

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    return this;
  }
  on(event: 'data' | 'end', listener: ((chunk: Buffer | string) => void) | (() => void)): this {
    if (event === 'data') this.data.add(listener as (chunk: Buffer | string) => void);
    else this.end.add(listener as () => void);
    return this;
  }
  removeListener(event: 'data' | 'end', listener: ((chunk: Buffer | string) => void) | (() => void)): this {
    if (event === 'data') this.data.delete(listener as (chunk: Buffer | string) => void);
    else this.end.delete(listener as () => void);
    return this;
  }
  resume(): this {
    setImmediate(() => this.deliver());
    return this;
  }
  pause(): this {
    return this;
  }
  /** Listeners still attached: a prompt that cleaned up leaves none. */
  get listeners(): number {
    return this.data.size + this.end.size;
  }

  private deliver(): void {
    if (this.data.size === 0) return;
    const next = this.queue.shift();
    if (next === undefined) {
      for (const l of [...this.end]) l();
      return;
    }
    if (typeof next !== 'string') {
      if (this.isRaw) for (const l of [...this.data]) l(String.fromCharCode(3));
      else this.interrupt();
      return;
    }
    if (this.isRaw) this.hiddenReads++;
    else this.events.push({ stream: 'stdin', text: `${next}\n` });
    for (const l of [...this.data]) l(`${next}${this.isRaw ? '\r' : '\n'}`);
  }
}

class Sink implements Output {
  readonly isTTY: boolean;
  constructor(
    private readonly name: 'stdout' | 'stderr',
    private readonly events: ScreenEvent[],
    tty: boolean,
    private readonly onWrite?: WorldOptions['onStdout'],
  ) {
    this.isTTY = tty;
  }
  write(text: string, done?: (err?: Error | null) => void): boolean {
    this.events.push({ stream: this.name, text });
    void Promise.resolve(this.onWrite?.(text)).then(() => done?.(), (err: Error) => done?.(err));
    return true;
  }
}

export interface WorldOptions {
  env: Record<string, string | undefined>;
  typed?: readonly Typed[];
  /** The machine's clock, in milliseconds. */
  startMs?: number;
  seams?: Seams;
  /** The fake servers' origins: the only ones the run may reach. */
  origins: readonly string[];
  /** Called on every wait, after the clock moved: a test moves its fakes here. */
  onSleep?: (ms: number) => void;
  /** A terminal on stdin and stderr (true by default). */
  tty?: boolean;
  /** The one thing the terminal lacks, with everything else as `tty` says. */
  lacks?: TerminalPart;
  timeoutMs?: number;
  /** Called on every trace event, as it happens: a test moves its fakes here. */
  onTrace?: (event: string) => void;
  /** Called on every write to stdout, after it is kept: a test stops the run here. The text is out once this ends, and fails on its way out where this rejects. */
  onStdout?: (text: string) => void | Promise<void>;
  /** The home folder; by default one that does not exist. */
  home?: string;
}

export interface World {
  ctx: Context;
  events: ScreenEvent[];
  trace: string[];
  clock: { ms: number };
  terminal: Terminal;
  controller: AbortController;
  /** Every stream, in order, as one text. */
  screen(): string;
  stdout(): string;
  stderr(): string;
}

export function world(options: WorldOptions): World & { home: string } {
  const events: ScreenEvent[] = [];
  const trace: string[] = [];
  const clock = { ms: options.startMs ?? Date.UTC(2026, 11, 2, 3, 5, 0) };
  const controller = new AbortController();
  const terminal = new Terminal(events, options.typed ?? [], () => controller.abort());
  const tty = options.tty ?? true;
  if (!tty || options.lacks === 'stdin.isTTY') Object.defineProperty(terminal, 'isTTY', { value: false });
  if (options.lacks === 'stdin.setRawMode') Object.defineProperty(terminal, 'setRawMode', { value: undefined });
  const home = options.home ?? join(tmpdir(), 'by-hand-home-not-created');
  const ctx: Context = {
    env: options.env,
    home,
    stdin: terminal,
    stdout: new Sink('stdout', events, tty, options.onStdout),
    stderr: new Sink('stderr', events, tty && options.lacks !== 'stderr.isTTY'),
    now: () => clock.ms,
    sleep: async (ms) => {
      clock.ms += ms;
      options.onSleep?.(ms);
      await new Promise((r) => setImmediate(r));
    },
    timeZone: 'America/Chicago',
    timeoutMs: options.timeoutMs ?? 2000,
    signal: controller.signal,
    fetch: guardedFetch(options.origins),
    ...(options.seams === undefined ? {} : { seams: options.seams }),
    trace: (e) => {
      trace.push(e);
      options.onTrace?.(e);
    },
  };
  const of = (s: ScreenEvent['stream'] | null) => () =>
    events
      .filter((e) => s === null || e.stream === s)
      .map((e) => e.text)
      .join('');
  return { ctx, events, trace, clock, terminal, controller, home, screen: of(null), stdout: of('stdout'), stderr: of('stderr') };
}

/** A temporary home folder, for the default keystores folder. */
export async function tempHome(): Promise<{ path: string; remove(): Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), 'by-hand-home-'));
  return { path, remove: () => rm(path, { recursive: true, force: true }) };
}

/** Runs one command in the world; its exit code. */
export function command(w: World, argv: readonly string[]): Promise<number> {
  return run(argv, w.ctx);
}

/** The screen's lines, each with its trailing spaces removed. */
export function lines(text: string): string[] {
  return text.split('\n').map((l) => l.replace(/\s+$/, ''));
}
