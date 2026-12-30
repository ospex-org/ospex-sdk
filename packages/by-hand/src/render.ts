// The rendering boundary. Only the sentences in words.ts reach the terminal, filled from checked values: addresses
// and hashes of their exact shape, numbers and amounts computed here, codes and states from fixed lists, and text
// from the chain only after checkText. The courier's own prose (`error`, `verdict.error`, `cross.message`) is never
// shown: X10 says, once a command, that some was held back.

import { createHmac, randomBytes } from 'node:crypto';
import { writeSync } from 'node:fs';
import { Socket } from 'node:net';
import type { Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Context, Output, RunState } from './context.js';
import { X10 } from './words.js';

/** One line to stdout. */
export function say(ctx: Context, line: string): void {
  ctx.stdout.write(`${line}\n`);
}

/**
 * Writes a text and tells whether all of it is out. A write to a pipe or a terminal can come back before that: it is
 * waited for. A stream to a file can take a part of the text and name no error: a file is written to by its descriptor.
 */
export async function writeOut(out: Output, text: string): Promise<boolean> {
  try {
    if (out instanceof Socket) await writeToSocket(out, text);
    else if (out.fd === undefined) await written(out, text);
    else writeAll(out.fd, text);
    return true;
  } catch {
    return false;
  }
}

/** Writes a text and waits until the stream says that it is out. It throws where the stream says that it failed. */
function written(out: Output, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    out.write(text, (err) => (err ? reject(err) : resolve()));
  });
}

/** The same for a pipe or a terminal. One that fails says so by an event too, which ends the process where nothing hears it. */
async function writeToSocket(out: Output & Socket, text: string): Promise<void> {
  const heard = (): void => undefined;
  out.once('error', heard);
  await written(out, text);
  out.off('error', heard);
}

/** Writes a text to an open file, part by part until all of it is there. It throws where the file takes no more. */
function writeAll(fd: number, text: string): void {
  let rest = Buffer.from(text);
  while (rest.length > 0) {
    const taken = writeSync(fd, rest);
    if (taken === 0) throw new Error('the file takes no more');
    rest = rest.subarray(taken);
  }
}

/** X10, once per command, when an answer carried prose the tool does not display. */
export function noteProse(ctx: Context, run: RunState): void {
  if (run.proseNoted) return;
  run.proseNoted = true;
  say(ctx, X10);
}

// ── Text from outside ───────────────────────────────────────────────────

// C0 and C1 controls, DEL, the line and paragraph separators, and the bidirectional overrides and isolates.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028-\u2029\u202a-\u202e\u2066-\u2069]/u;

/**
 * Whether a string from outside may be printed: no control sequence, and no protected value. A string that fails is
 * never printed, and never changed to make it pass.
 */
export function checkText(ctx: Context, text: string, secrets: Protected): boolean {
  if (text.length === 0 || text.length > 200) return false;
  if (CONTROL.test(text)) return false;
  if (secrets.heldIn(text)) return false;
  void ctx;
  return true;
}

/**
 * What no text from outside may hold in this run, compared without regard to case: the parts of the two configured
 * addresses (settingSecrets); each password typed at the prompt, from when it is typed; and the unlocked key's hex,
 * with or without 0x, from the unlock. Neither the password nor the key is kept. A typed password is kept only as its
 * length and a digest keyed by a random value made for this run. The key is found by deriving the account of each run
 * of 64 hex digits in the text.
 */
export class Protected {
  private readonly parts: readonly string[];
  private readonly salt = randomBytes(32);
  private readonly typed: Array<{ length: number; digest: string }> = [];
  private account: Address | null = null;

  constructor(urls: readonly string[]) {
    this.parts = settingSecrets(urls);
  }

  /** A password as typed at the prompt. */
  password(typed: string): void {
    const lower = typed.toLowerCase();
    if (lower.length > 0) this.typed.push({ length: lower.length, digest: this.digest(lower) });
  }

  /** The unlocked account: from here, text holding its key's hex is refused. */
  key(account: Address): void {
    this.account = account;
  }

  /** Whether a text holds any protected value. */
  heldIn(text: string): boolean {
    const lower = text.toLowerCase();
    if (this.parts.some((s) => lower.includes(s.toLowerCase()))) return true;
    for (const { length, digest } of this.typed) {
      for (let i = 0; i + length <= lower.length; i++) if (this.digest(lower.slice(i, i + length)) === digest) return true;
    }
    if (this.account !== null) {
      for (const run of lower.match(/[0-9a-f]{64,}/g) ?? []) {
        for (let i = 0; i + 64 <= run.length; i++) if (isKeyOf(run.slice(i, i + 64), this.account)) return true;
      }
    }
    return false;
  }

  private digest(s: string): string {
    return createHmac('sha256', this.salt).update(s, 'utf8').digest('hex');
  }
}

/** Whether 64 hex digits are the private key of an account. */
function isKeyOf(hex: string, account: Address): boolean {
  try {
    return privateKeyToAccount(`0x${hex}`).address === account;
  } catch {
    return false;
  }
}

/**
 * The parts of the configured addresses, each as written and percent-decoded: the whole address and its host; its
 * user name and password; its query, and each query value; its path when it is not "/", and each path segment of 8
 * characters or more. A shorter path segment is treated as a route word, such as "v2", and is not matched alone: this
 * is a rule with a named limit, not a proof that no short credential can pass.
 */
export function settingSecrets(urls: readonly string[]): string[] {
  const out = new Set<string>();
  const add = (s: string, min = 1): void => {
    for (const v of [s, decoded(s)]) if (v.length >= min) out.add(v);
  };
  for (const u of urls) {
    out.add(u);
    try {
      const parsed = new URL(u);
      add(parsed.host);
      add(parsed.hostname);
      add(parsed.username);
      add(parsed.password);
      add(parsed.search);
      for (const pair of parsed.search.slice(1).split('&')) {
        const at = pair.indexOf('=');
        if (at < 0) continue;
        const value = pair.slice(at + 1);
        add(value);
        add(value.replace(/\+/g, ' '));
      }
      if (parsed.pathname !== '/') add(parsed.pathname);
      for (const segment of parsed.pathname.split('/')) add(segment, 8);
    } catch {
      /* a setting that does not parse is refused before it is used */
    }
  }
  return [...out];
}

/** A URL part with its escapes decoded, or as written where they do not decode. */
function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ── Numbers ─────────────────────────────────────────────────────────────

/** An amount in a coin's smallest unit, exact, with every trailing zero trimmed: 0.03, 0.0201, 0.5, 0. */
export function amount(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const part = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${part === '' ? '' : `.${part}`}`;
}

export const usdc = (units: bigint): string => amount(units, 6);
export const pol = (wei: bigint): string => amount(wei, 18);
export const gwei = (wei: bigint): string => amount(wei, 9);

/** A block number or gas limit, with thousands commas. */
export function commas(n: bigint | number): string {
  return BigInt(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// ── Times ───────────────────────────────────────────────────────────────

function parts(ctx: Context, seconds: bigint, withSeconds: boolean): Record<string, string> {
  const format = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hour12: true,
    timeZoneName: 'short',
    ...(ctx.timeZone === undefined ? {} : { timeZone: ctx.timeZone }),
  });
  const out: Record<string, string> = {};
  for (const p of format.formatToParts(new Date(Number(seconds) * 1000))) out[p.type] = p.value;
  return out;
}

function clock(p: Record<string, string>, withSeconds: boolean): string {
  return `${p.hour}:${p.minute}${withSeconds ? `:${p.second}` : ''} ${(p.dayPeriod ?? '').toUpperCase()}`;
}

/** `Tue 12/1 10:00 PM CST` */
export function dayTime(ctx: Context, seconds: bigint): string {
  const p = parts(ctx, seconds, false);
  return `${p.weekday} ${p.month}/${p.day} ${clock(p, false)} ${p.timeZoneName}`;
}

/** `Tue 12/1 9:05:12 PM CST` */
export function dayTimeSeconds(ctx: Context, seconds: bigint): string {
  const p = parts(ctx, seconds, true);
  return `${p.weekday} ${p.month}/${p.day} ${clock(p, true)} ${p.timeZoneName}`;
}

/** `9:05:42 PM CST` */
export function timeSecondsZone(ctx: Context, seconds: bigint): string {
  const p = parts(ctx, seconds, true);
  return `${clock(p, true)} ${p.timeZoneName}`;
}

/** `9:05:13 PM`, from the machine's clock in milliseconds: the stamp on a record's change. */
export function machineTime(ctx: Context, ms: number): string {
  const p = parts(ctx, BigInt(Math.floor(ms / 1000)), true);
  return clock(p, true);
}

// ── The fields block ────────────────────────────────────────────────────

/** One line of the fields block: two spaces, the name padded to fourteen columns, the value. */
export function field(name: string, value: string): string {
  return `  ${name.padEnd(14, ' ')}${value}`;
}
