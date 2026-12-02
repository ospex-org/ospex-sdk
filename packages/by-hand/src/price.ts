// Prices, in integers and exact fractions only.
//
// A tick is a signer's own decimal odds times 100, from 101 to 10,100. Against a quote at maker tick R the bettor
// stakes R - 100 for every 100 the maker stakes, so the bettor's exact decimal is R / (R - 100) and the maker's is
// R / 100. A typed price is American odds, or decimal odds read as hundredths. No price is shown better than it is.

export type Odds = 'american' | 'decimal';

export const MIN_TICK = 101;
export const MAX_TICK = 10_100;

/** A typed price: American odds, or decimal odds as hundredths (1.91 is 191). */
export type Typed = { odds: 'american'; american: number } | { odds: 'decimal'; hundredths: number };

/** An exact fraction num / den, both positive. */
export interface Fraction {
  num: number;
  den: number;
}

const AMERICAN = /^[+-]?[0-9]+$/;
const DECIMAL = /^[0-9]+(\.[0-9]{1,2})?$/;

/** American odds from -10000 to -100 or from +100 to +10000; null for anything else. `100` and `-100` are both even money. */
export function parseAmerican(text: string): number | null {
  if (!AMERICAN.test(text)) return null;
  const digits = text.replace(/^[+-]/, '');
  if (digits.length > 6) return null;
  const magnitude = Number(digits);
  if (magnitude < 100 || magnitude > 10_000) return null;
  return text.startsWith('-') ? -magnitude : magnitude;
}

/** Decimal odds from 1.01 to 101.00 with at most two places, as hundredths; null for anything else. */
export function parseDecimal(text: string): number | null {
  if (!DECIMAL.test(text)) return null;
  const [whole, part = ''] = text.split('.') as [string, string?];
  if (whole.length > 4) return null;
  const hundredths = Number(whole) * 100 + Number(part.padEnd(2, '0'));
  if (hundredths < MIN_TICK || hundredths > MAX_TICK) return null;
  return hundredths;
}

/** The typed price's exact decimal. */
export function exactDecimal(t: Typed): Fraction {
  if (t.odds === 'decimal') return { num: t.hundredths, den: 100 };
  const a = t.american;
  if (a >= 100) return { num: 100 + a, den: 100 };
  return { num: -a + 100, den: -a };
}

/**
 * The quote's tick: the lowest tick whose bettor decimal is at most the typed one, so a bettor's price is never
 * better than the maker typed.
 */
export function quoteTick(t: Typed): number {
  if (t.odds === 'decimal') {
    const n = t.hundredths;
    return ceilDiv(100 * n, n - 100);
  }
  const a = t.american;
  if (a >= 100) return 100 + ceilDiv(10_000, a);
  return 100 - a;
}

/** The bet's limit tick: floor(100 x the typed price's exact decimal), the nearest step at or below it. */
export function betLimit(t: Typed): number {
  if (t.odds === 'decimal') return t.hundredths;
  const a = t.american;
  if (a >= 100) return 100 + a;
  return 100 + Math.floor(10_000 / -a);
}

/** The highest maker tick a bet at limit B meets: (R - 100)(B - 100) <= 10,000. */
export function highestMeetingTick(limit: number): number {
  return Math.min(MAX_TICK, 100 + Math.floor(10_000 / (limit - 100)));
}

/** Whether a bet at limit B meets a quote at maker tick R. */
export function meets(limit: number, tick: number): boolean {
  return (tick - 100) * (limit - 100) <= 10_000;
}

// ── Display ─────────────────────────────────────────────────────────────

function signed(n: number): string {
  return n >= 0 ? `+${n}` : `-${-n}`;
}

/** The bettor's American odds at maker tick R, never better than the exact price. */
export function bettorAmerican(tick: number): string {
  return tick <= 200 ? signed(Math.floor(10_000 / (tick - 100))) : signed(-(tick - 100));
}

/** The maker's American odds at its own tick R, never better than the exact price. */
export function makerAmerican(tick: number): string {
  return tick >= 200 ? signed(tick - 100) : signed(-ceilDiv(10_000, tick - 100));
}

/** A fraction as decimal odds rounded down to three places, trailing zeros trimmed to no fewer than two. */
export function decimalDown(f: Fraction): string {
  const thousandths = Math.floor((1000 * f.num) / f.den);
  const whole = Math.floor(thousandths / 1000);
  let part = String(thousandths % 1000).padStart(3, '0');
  if (part.endsWith('0')) part = part.slice(0, 2);
  return `${whole}.${part}`;
}

/** The bettor's price at maker tick R, in the command's odds. */
export function bettorPrice(tick: number, odds: Odds): string {
  return odds === 'american' ? bettorAmerican(tick) : decimalDown({ num: tick, den: tick - 100 });
}

/** The maker's price at its own tick R, in the command's odds. */
export function makerPrice(tick: number, odds: Odds): string {
  return odds === 'american' ? makerAmerican(tick) : decimalDown({ num: tick, den: 100 });
}

/** The typed price as the tool repeats it: American with its sign, decimal with two places. */
export function typedText(t: Typed): string {
  if (t.odds === 'decimal') return `${Math.floor(t.hundredths / 100)}.${String(t.hundredths % 100).padStart(2, '0')}`;
  return signed(t.american);
}

/**
 * Whether the displayed bettor price at tick R differs from the typed price: Q5's trigger. American +100 and -100
 * are the same price; a decimal is compared by value.
 */
export function displayDiffers(t: Typed, tick: number): boolean {
  if (t.odds === 'american') {
    const shown = bettorAmerican(tick);
    const typed = Math.abs(t.american) === 100 ? '+100' : signed(t.american);
    return shown !== typed;
  }
  const shown = decimalDown({ num: tick, den: tick - 100 });
  const [whole, part = ''] = shown.split('.') as [string, string?];
  const shownThousandths = Number(whole) * 1000 + Number(part.padEnd(3, '0'));
  return shownThousandths !== t.hundredths * 10;
}

/**
 * K8's `{type}`: what to type to take the quote at tick R. In American, the bettor's displayed price; in decimal,
 * the bettor's exact decimal rounded down to two places. Either meets R.
 */
export function typeToTake(tick: number, odds: Odds): string {
  if (odds === 'american') return bettorAmerican(tick);
  const hundredths = Math.floor((100 * tick) / (tick - 100));
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`;
}

function ceilDiv(a: number, b: number): number {
  return Math.floor((a + b - 1) / b);
}
