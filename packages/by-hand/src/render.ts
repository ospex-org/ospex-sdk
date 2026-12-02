// The rendering boundary. Only the sentences in words.ts reach the terminal, filled from checked values: addresses
// and hashes of their exact shape, numbers and amounts computed here, codes and states from fixed lists, and text
// from the chain only after checkText. The courier's own prose (`error`, `verdict.error`, `cross.message`) is never
// shown: X10 says, once a command, that some was held back.

import type { Context, RunState } from './context.js';
import { X10 } from './words.js';

/** One line to stdout. */
export function say(ctx: Context, line: string): void {
  ctx.stdout.write(`${line}\n`);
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
 * Whether a string from outside may be printed: no control sequence, and nothing that would show a configured
 * address. A string that fails is never printed, and never changed to make it pass.
 */
export function checkText(ctx: Context, text: string, secrets: readonly string[]): boolean {
  if (text.length === 0 || text.length > 200) return false;
  if (CONTROL.test(text)) return false;
  const lower = text.toLowerCase();
  for (const s of secrets) {
    if (s.length > 0 && lower.includes(s.toLowerCase())) return false;
  }
  void ctx;
  return true;
}

/** The configured addresses and their hosts: what checkText keeps off the screen. */
export function settingSecrets(urls: readonly string[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    out.push(u);
    try {
      const parsed = new URL(u);
      if (parsed.host !== '') out.push(parsed.host);
      if (parsed.hostname !== '' && parsed.hostname !== parsed.host) out.push(parsed.hostname);
    } catch {
      /* a setting that does not parse is refused before it is used */
    }
  }
  return out;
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
